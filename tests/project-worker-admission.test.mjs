import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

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
