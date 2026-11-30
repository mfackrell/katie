import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

test('native research search count fits exact retained worker capacity without dropping required research',()=>{
 const {researchToolCalls}=modules()('@/lib/missions/request-budget');
 assert.equal(researchToolCalls(7000,2000,3000),0);
 assert.equal(researchToolCalls(25000,2000,3000),2);
 assert.equal(researchToolCalls(12999,2000,3000),0);
 assert.equal(researchToolCalls(13000,2000,3000),1);
 assert.equal(researchToolCalls(37000,2000,3000),4);
 assert.equal(researchToolCalls(600000,2000,3000),4);
 assert.equal(researchToolCalls(NaN,2000,3000),0);
});

test('project research excludes unpriced models from decision and execution inventories',async()=>{
 const fresh=new Date().toISOString();
 const rows=[
  {provider_name:'grok',model_id:'grok-4.3',pricing_status:'missing',pricing_verified_at:null,pricing_input_per_1m:null,pricing_output_per_1m:null},
  {provider_name:'openai',model_id:'gpt-5.3-codex',pricing_status:'verified',pricing_verified_at:fresh,pricing_input_per_1m:'1.75',pricing_output_per_1m:'14'},
 ];
 const providers=rows.map(r=>({name:r.provider_name,listModels:async()=>[r.model_id]}));
 let routed=false;
 const load=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:async()=>({data:rows,error:null})})})},
  '@/lib/providers':{getAvailableProviders:()=>providers},
  '@/lib/router/provider-health':{filterProvidersBySharedHealth:async p=>({providers:p}),recordSharedProviderFailure:async()=>{}},
  '@/lib/router/master-router':{chooseProvider:async(_p,_c,allowed,options)=>{
   routed=true;
   assert.deepEqual(Array.from(allowed,p=>p.name),['openai']);
   assert.equal(options.candidateAllowed('grok','grok-4.3'),false);
   assert.equal(options.candidateAllowed('openai','gpt-5.3-codex'),true);
   return {provider:providers[1],modelId:'gpt-5.3-codex',fallbackChain:[{provider:providers[0],modelId:'grok-4.3'}],reasoning:'Verified research model'};
  }},
 });
 const result=await load('@/lib/orchestration/routing').orchestrationChoices({objective:'Research source evidence',instruction:'Read-only research',requestId:'worker',research:true,projectPricing:true});
 assert.equal(routed,true);
 assert.deepEqual(Array.from(result,c=>c.provider.name+':'+c.modelId),['openai:gpt-5.3-codex']);
 const {eligibleProjectPrice}=load('@/lib/orchestration/routing');
 const now=Date.now(),valid={...rows[1],pricing_verified_at:new Date(now).toISOString()};
 assert.equal(eligibleProjectPrice(valid,now),true);
 for(const patch of [{pricing_status:'missing'},{pricing_verified_at:null},{pricing_verified_at:new Date(now-86400000).toISOString()},{pricing_verified_at:new Date(now+1).toISOString()},{pricing_input_per_1m:null},{pricing_output_per_1m:'NaN'},{pricing_output_per_1m:-1}])
  assert.equal(eligibleProjectPrice({...valid,...patch},now),false,JSON.stringify(patch));
 assert.equal(eligibleProjectPrice({...valid,pricing_input_per_1m:0},now),true,'Verified zero price remains valid');
});

test('commissioning rejects the observed 7000-token research contract without changing it',()=>{
 const {smartContractFields}=modules()('@/lib/projects/smart-diagnostics');
 const c={objective:'Research a bounded requirement',parentObjective:'Parent objective',deliverable:'Source-backed findings',instruction:'Consult primary sources',capability:'research',acceptance:[{criterion:'Supported findings',evidence:'Citations'}],inventory:[{item:'Request',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'Bounded evidence',uncertainty:'Source gaps',tokens:5000,seconds:1800},tokens:7000,maxAssignments:1,deadline:'2026-12-02T16:47:22Z'};
 const before=JSON.stringify(c);
 assert.deepEqual(Array.from(smartContractFields(c,'Parent objective','Project objective',undefined,undefined)),['tokens.researchExecutionFloor','estimate.tokens.researchExecutionFloor']);
 assert.equal(JSON.stringify(c),before);
 const sized={...c,tokens:50000,estimate:{...c.estimate,tokens:45000}};
 assert.deepEqual(Array.from(smartContractFields(sized,'Parent objective','Project objective','work',{tools:['research']})),[]);
 assert.deepEqual(Array.from(smartContractFields({...c,capability:'analysis'},'Parent objective','Project objective','work',{tools:['analysis']})),[]);
});

test('routine, foreign and closed exceptions cannot reach SQL escalation',()=>{
 const {assertManagementEvidenceCommands}=modules()('@/lib/projects/organization');
 const principal={id:'director',parent_id:null},command={action:'escalate',exceptionId:'exception'};
 for(const e of [{reason:'routine',owner_id:'director',status:'open'},{reason:'scope',owner_id:'other',status:'open'},{reason:'scope',owner_id:'director',status:'resolved'}]){
  assert.throws(()=>assertManagementEvidenceCommands(principal,[principal],[command],{exceptions:[{id:'exception',...e}],bindings:[],evidence:[]}),error=>error.evidence.code==='exception_escalation');
 }
 assert.doesNotThrow(()=>assertManagementEvidenceCommands(principal,[principal],[command],{exceptions:[{id:'exception',reason:'scope',owner_id:'director',status:'open'}],bindings:[],evidence:[]}));
});

test('research dispatch reserves and sends only the search calls admitted by the retained contract',async()=>{
 for(const remaining of [7000,13000,25000,37000]){
  const events=[],requests=[];
  const load=modules({
   '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>{const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;}})},
   '@/lib/orchestration/routing':{orchestrationChoices:async()=>[{provider:{name:'openai'},modelId:'gpt-5.4',reasoning:'Controlled research fixture'}],orchestrationFailure:async()=>assert.fail('Budget denial is not a provider outage')},
   '@/lib/orchestration/bounded-provider':{boundedProvider:()=>({post:async()=>({input_tokens:1744}),responses:{create:async request=>{
    requests.push(request);return {id:'resp_research_fixture',status:'completed',output_text:'Verified primary evidence.',output:[{content:[{annotations:[{type:'url_citation',url:'https://example.com/primary',title:'Fixture evidence'}]}]}],usage:{total_tokens:100}};
   }}})},
   '@/lib/missions/store':{rpc:async(name,args)=>{
    events.push({name,...args});
    if(name==='project_provider_mode')return false;
    if(name==='developer_bound_mission_authority')return null;
    if(name==='mission_call_capacity')return {authorized:true,remainingTokens:remaining,callsRemaining:10,routingCallsRemaining:10};
    if(name==='reserve_mission_call'){assert.ok(args.p_tokens<=remaining);return true;}
    if(name==='finish_mission_call')return true;
    assert.fail('Unexpected RPC '+name);
   }},
  });
  const claim={mission:{id:'m',project_id:'p',project_kind:'research',objective:'Read primary evidence',team:[{id:'worker',config:{research:true}}],deadline:new Date(Date.now()+600000).toISOString()},job:{id:'j',agent_id:'worker',role:'work',instruction:'Inspect primary sources',payload:{},lease:'l',lease_until:new Date(Date.now()+360000).toISOString()}};
  const run=()=>load('@/lib/missions/model').missionModel(claim,'Consult primary evidence','Bounded evidence','research');
  if(remaining===7000){await assert.rejects(run(),e=>e.partial?.admissionDenied===true);assert.equal(requests.length,0);assert.equal(events.filter(e=>e.name==='reserve_mission_call').length,0);continue;}
  const result=await run(),searchCalls=Math.floor((remaining-5000)/8000);
  assert.equal(requests.length,1);assert.equal(requests[0].max_tool_calls,searchCalls);assert.equal(requests[0].tool_choice,'required');
  assert.equal(events.find(e=>e.name==='reserve_mission_call').p_tokens,5000+searchCalls*8000);
  assert.equal(result.sources.length,1);
 }
});
