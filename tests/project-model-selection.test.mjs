import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

// A project's assignment is given its model once. The recorded planning of a game project spent one routing call before
// every call of a model, and all of them chose the same writer again. The real missionModel and the real
// orchestrationChoices run here; the ledger, the providers and the ranking are given.
const PRICED={is_active:true,reasoning_tier:'high',capability_status:'verified',routing_eligibility:'verified',pricing_status:'verified',pricing_input_per_1m:1,pricing_output_per_1m:2};
function office({fail=()=>null,available={openai:['writer','other'],anthropic:['reviewer']},project='project'}={}){
 const calls=[],routed=[],jobs=new Map(),provider=name=>({name,listModels:async()=>available[name]??[]}),stamp=new Date().toISOString();
 // What mission_model_selection reads from the ledger (its own test runs it in PostgreSQL).
 const group=role=>['compose','revise'].includes(role)?'text':role;
 const selection=id=>{const last=calls.filter(c=>c.operation!=='routing'&&(c.job===id||group(jobs.get(c.job))===group(jobs.get(id))&&['text','review'].includes(group(jobs.get(id))))).at(-1);return last?.status==='completed'?last.model:null;};
 const load=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:()=>({select:async()=>({data:Object.entries({openai:['writer','other'],anthropic:['reviewer']}).flatMap(([provider_name,ids])=>ids.map(model_id=>({...PRICED,provider_name,model_id,pricing_verified_at:stamp,capability_verified_at:stamp}))),error:null})})})},
  '@/lib/providers':{getAvailableProviders:()=>['openai','anthropic'].map(provider)},
  '@/lib/router/provider-health':{filterProvidersBySharedHealth:async p=>({providers:p}),recordSharedProviderFailure:async()=>{}},
  '@/lib/router/provider-error':{classifyGenerationFailure:()=>'provider'},
  '@/lib/orchestration/request-rejection':{rejectedBeforeInference:()=>false,boundedModelSupported:()=>true},
  '@/lib/router/master-router':{chooseProvider:async(_prompt,_context,providers,options)=>{
   const review=options.requestIntent==='assistant-reflection',ranked=(review?['anthropic:reviewer','openai:writer']:['openai:writer','anthropic:reviewer','openai:other']).map(k=>k.split(':')).filter(([p,m])=>providers.some(x=>x.name===p)&&options.candidateAllowed(p,m));
   const [first,...rest]=ranked.map(([p,modelId])=>({provider:providers.find(x=>x.name===p),modelId}));
   await first.provider.generate({modelId:first.modelId,persona:'Route',history:[],summary:'',user:'Choose'});routed.push(first.modelId);
   return {...first,fallbackChain:rest,reasoning:'Ranked'};
  }},
  '@/lib/orchestration/bounded-provider':{boundedProvider:()=>({post:async()=>({input_tokens:100}),responses:{create:async request=>{
   const call=calls.at(-1),error=call.operation==='routing'?null:fail(call,calls);if(error)throw error;
   return {id:'resp',requestId:'req',status:'completed',output:[],output_text:'{"commands":[]}',usage:{input_tokens:100,output_tokens:10,total_tokens:110},request};}}})},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   if(name==='mission_model_selection')return selection(args.p_job);
   if(name==='reserve_mission_call'||name==='reserve_mission_routing_call'){calls.push({id:args.p_call,job:args.p_id,model:args.p_model,operation:name==='reserve_mission_call'?'execution':'routing',status:'reserved'});return true;}
   if(name==='finish_mission_call'){const call=calls.find(c=>c.id===args.p_call);if(call.status==='reserved')call.status=args.p_tokens===null?'uncertain':'completed';return null;}
   if(name==='developer_bound_mission_authority')return null;
   if(name.endsWith('_call_capacity'))return {authorized:true,metered:true,remainingTokens:120000,stageRemainingTokens:120000,callsRemaining:9,routingCallsRemaining:9};
   return true;}}
 });
 const {missionModel}=load('@/lib/missions/model');
 const call=(job,role,{tools='none',kind='specification',format}={})=>{jobs.set(job,role);const until=new Date(Date.now()+12*60000).toISOString();
  return missionModel({mission:{id:'mission',project_id:project,project_kind:kind,project_evidence:{},objective:'Deliver the outcome',team:[{id:'agent',config:{research:true}}],deadline:until},
   job:{id:job,job_key:job,agent_id:'agent',role,instruction:'Do the work',lease:'lease',lease_until:until,payload:{},result:null}},'Answer in JSON','Evidence',tools,format);};
 return {call,calls,routed,count:operation=>calls.filter(c=>c.operation===operation).length};
}

test('one choice serves every call, attempt and revision of a text, and the review has its own',async()=>{
 const o=office();
 // The calls of a recorded specification mission: two choices of files, the text, its review, and three versions of the revision.
 for(const format of ['source_selection','source_selection',undefined])assert.equal((await o.call('compose','compose',{format})).model,'writer');
 assert.equal((await o.call('review','review',{format:'comparison'})).model,'reviewer');
 for(let i=0;i<3;i++)assert.equal((await o.call('revision','revise')).model,'writer');
 assert.equal((await o.call('review_again','review',{format:'comparison'})).model,'reviewer','the second review never takes the model of the writer');
 assert.equal(o.count('execution'),8);assert.deepEqual(o.routed,['writer','reviewer'],'eight calls, two choices; before there was one for each call');
});

test('another assignment makes its own choice',async()=>{
 const o=office();await o.call('first','work',{kind:'organization_work'});await o.call('second','work',{kind:'organization_work'});await o.call('second','work',{kind:'organization_work'});
 assert.equal(o.routed.length,2);
});

test('a model that fails is replaced in the same call, and the one that works is kept from then on',async()=>{
 let broken=false;const o=office({fail:call=>broken&&call.model==='openai:writer'?Object.assign(Error('Service unavailable'),{status:503}):null});
 await o.call('compose','compose');broken=true;
 const answer=await o.call('compose','compose');
 assert.equal(answer.model,'reviewer');assert.deepEqual(answer.attemptedModels,['openai:writer','anthropic:reviewer'],'the failed model is not asked twice');
 assert.equal(o.routed.length,2);
 assert.equal((await o.call('compose','compose')).model,'reviewer');assert.equal(o.routed.length,2);
});

test('a choice whose last call failed altogether is made again by the next attempt',async()=>{
 let broken=true;const o=office({fail:()=>broken?Object.assign(Error('Service unavailable'),{status:503}):null});
 await assert.rejects(o.call('compose','compose'),/Service unavailable/);broken=false;
 await o.call('compose','compose');assert.equal(o.routed.length,2);
});

test('a kept model must still be eligible: one that its account no longer offers is replaced',async()=>{
 const available={openai:['writer','other'],anthropic:['reviewer']},o=office({available});
 await o.call('compose','compose');available.openai=['other'];
 assert.equal((await o.call('compose','compose')).model,'reviewer');assert.equal(o.routed.length,2);
});

test('work outside a project is routed for every call, as before',async()=>{
 const o=office({project:null});for(let i=0;i<3;i++)await o.call('compose','compose');
 assert.equal(o.routed.length,3);
});

test('the receipts of a kept choice are found behind the attempt that made it, and nowhere else',()=>{
 const {selectionRouting}=modules()('@/lib/missions/model-selection');
 const call=(lease,n,operation,model='openai:writer')=>({lease,created_at:`2026-01-01T00:00:0${n}Z`,model,provider_receipt:{receipt:{operation}}});
 const first=call('a',1,'routing'),wrote=call('a',2,'execution'),again=call('b',3,'execution'),third=call('c',4,'execution'),all=[first,wrote,again,third];
 assert.deepEqual(selectionRouting([first],wrote,all),[first]);assert.deepEqual(selectionRouting([first],third,all),[first],'also over several attempts');
 const own=call('c',3,'routing');assert.deepEqual(selectionRouting([first,own],third,all),[own]);
 assert.deepEqual(selectionRouting([call('z',1,'routing')],third,all),[],'a routing call that no such attempt used proves nothing');
 assert.deepEqual(selectionRouting([first],call('c',4,'execution','grok:other'),all),[],'nor does the choice of another model');
});
