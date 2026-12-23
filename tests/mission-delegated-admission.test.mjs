import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const refusal=message=>'Mission state operation failed: '+JSON.stringify({code:'P0001',details:null,hint:null,message});
function fixture({nativeMessage='Delegated resource authority exhausted',denyAll=false,capacity={authorized:true,remainingTokens:8000,callsRemaining:4,routingCallsRemaining:8},countError,count=100}={}){
 const reservations=[],dispatches=[],counted=[],settled=[];let routing=0,capacityReads=0;
 const choices=[{provider:{name:'anthropic'},modelId:'claude-opus-5-5',reasoning:'primary'},
  {provider:{name:'openai'},modelId:'gpt-6.2-sol',reasoning:'existing eligible alternative'}];
 const load=modules({
  '@/lib/projects/organization':{executiveChoices:async value=>value},
  '@/lib/orchestration/routing':{orchestrationChoices:async()=>{routing++;return choices;},orchestrationFailure:async()=>{throw Error('A local admission refusal must not be treated as a provider outage');}},
  '@/lib/orchestration/bounded-provider':{boundedProvider:choice=>({
   post:async()=>{counted.push(choice.modelId);if(countError)throw countError;return{input_tokens:choice.provider.name==='anthropic'?10000:count};},
   responses:{create:async request=>{dispatches.push(request);return{id:'authenticated-response',status:'completed',output_text:'Independent review complete',output:[],usage:{total_tokens:125}};}},
  })},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:null})})})})})},
  '@/lib/missions/provider-receipt':{finishMissionCall:async(...args)=>{settled.push(args);}},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   if(name==='project_provider_mode')return false;
   if(name==='developer_bound_mission_authority')return null;
   if(name==='reserve_mission_call'){
    reservations.push(args);
    if(denyAll||args.p_model.startsWith('anthropic:'))throw Error(refusal(nativeMessage));
    return true;
   }
   if(name==='mission_call_capacity'){capacityReads++;return capacity;}
   throw Error('Unexpected state operation: '+name);
  }},
 });
 const claim={mission:{id:'mission',project_id:'project',project_kind:'research',objective:'Review the saved requirements in 700 words',deadline:new Date(Date.now()+3600000).toISOString(),project_evidence:{},team:[{id:'reviewer',config:{research:false}}]},
  job:{id:'assignment',agent_id:'reviewer',lease:'current-lease',lease_until:new Date(Date.now()+360000).toISOString(),role:'review',job_key:'review',instruction:'Independently review the saved candidate',payload:{}}};
 return {run:()=>load('@/lib/missions/model').missionModel(claim,'Preserve all source requirements','Exact saved candidate: confidential source text'),reservations,dispatches,counted,settled,routing:()=>routing,capacityReads:()=>capacityReads};
}

test('delegated reservation refusal tries the existing eligible chain without another router or a rejected-provider dispatch',async()=>{
 const t=fixture();const result=await t.run();
 assert.equal(result.provider,'openai');assert.equal(t.routing(),1);
 assert.deepEqual(t.counted,['claude-opus-5-5','gpt-6.2-sol']);
 assert.deepEqual(t.reservations.map(value=>value.p_model),['anthropic:claude-opus-5-5','openai:gpt-6.2-sol']);
 assert.deepEqual(t.reservations.map(value=>value.p_tokens),[10000+256+5000,100+256+5000]);
 assert.deepEqual(t.dispatches.map(value=>value.model),['gpt-6.2-sol']);
 // One read explains the refusal, the other asks what the next model may think.
 assert.equal(t.capacityReads(),2);assert.equal(t.dispatches[0].reasoning,undefined);assert.equal(t.settled.length,1);
});

test('expired, exhausted or unavailable native authority stops the existing chain before another count or provider call',async()=>{
 for(const capacity of [null,{authorized:false,remainingTokens:8000,callsRemaining:4,routingCallsRemaining:8},
  {authorized:true,remainingTokens:0,callsRemaining:4,routingCallsRemaining:8},
  {authorized:true,remainingTokens:8000,callsRemaining:0,routingCallsRemaining:8}]){
  const t=fixture({capacity});
  await assert.rejects(t.run(),error=>error.partial?.admissionDenied===true&&error.partial.admissionDiagnostic?.nativeAdmission==='delegated_resource');
  assert.equal(t.reservations.length,1);assert.equal(t.counted.length,1);assert.equal(t.dispatches.length,0);
 }
});

test('all refused candidates preserve only bounded count diagnostics and the measured reservation',async()=>{
 const secret='sk-private-source-and-provider-response-body';
 const t=fixture({denyAll:true,countError:Object.assign(Error(secret),{code:'invalid_request_error',status:400,body:secret,requestId:secret})});
 await assert.rejects(t.run(),error=>{
  assert.equal(error.partial.admissionDenied,true);
  assert.deepEqual(Array.from(error.partial.attemptedModels),['anthropic:claude-opus-5-5','openai:gpt-6.2-sol']);
  const diagnostic=error.partial.admissionDiagnostic;
  assert.equal(diagnostic.countMethod,'conservative-bytes');assert.equal(diagnostic.countedInputTokens,null);
  assert.equal(diagnostic.inputTokens+diagnostic.outputTokens,diagnostic.reservedTokens);
  assert.equal(diagnostic.reservedTokens,t.reservations.at(-1).p_tokens);
  assert.equal(diagnostic.countFailure.code,'invalid_request_error');assert.equal(diagnostic.countFailure.httpStatus,400);
  assert.equal(JSON.stringify(error.partial).includes(secret),false);
  assert.equal(JSON.stringify(error.partial).includes('confidential source text'),false);
  return true;
 });
 assert.equal(t.dispatches.length,0);assert.equal(t.routing(),1);assert.equal(t.settled.length,0);
});

test('unsafe count error fields are replaced by a fixed code and omitted status',async()=>{
 for(const code of ['private body with spaces','sk-private-token']){
  const t=fixture({denyAll:true,countError:Object.assign(Error('private body'),{code,status:'400'})});
  await assert.rejects(t.run(),error=>{
   assert.equal(error.partial.admissionDiagnostic.countFailure.code,'token_count_unavailable');
   assert.equal('httpStatus' in error.partial.admissionDiagnostic.countFailure,false);return true;
  });
 }
});

test('SMART token admission retains the same bounded alternative behavior',async()=>{
 const t=fixture({nativeMessage:'SMART cumulative token authority exhausted'});
 assert.equal((await t.run()).provider,'openai');assert.equal(t.dispatches.length,1);assert.equal(t.routing(),1);
});

test('other native authorization errors remain fatal and cannot be reclassified as model capacity',async()=>{
 const t=fixture({nativeMessage:'Project monetary authority exhausted'});
 await assert.rejects(t.run(),/Project monetary authority exhausted/);
 assert.equal(t.capacityReads(),0);assert.equal(t.reservations.length,1);assert.equal(t.dispatches.length,0);assert.equal(t.counted.length,1);
});
