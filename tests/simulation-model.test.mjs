import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture,counterCheck} from './fixtures/game-project.mjs';

// The writer uses its simulator inside its one step, and every request of it is admitted and recorded like any other
// (lib/missions/model.ts). The real model code runs on a recording provider and store.
async function step(provider,answers,{minutes=12}={}){
 const model={openai:'gpt-5.3-codex',anthropic:'claude-opus-5-5',google:'gemini-3-pro'}[provider],bodies=[],ledger=[],previous=globalThis.fetch;
 const keys={OPENAI_API_KEY:process.env.OPENAI_API_KEY,CLAUDE_API_KEY:process.env.CLAUDE_API_KEY,GOOGLE_API_KEY:process.env.GOOGLE_API_KEY};
 for(const key of Object.keys(keys))process.env[key]='local-fixture';
 globalThis.fetch=async(url,options)=>{
  if(/input_tokens$|count_tokens$|:countTokens$/.test(String(url)))return new Response(JSON.stringify({input_tokens:100,totalTokens:100}));
  bodies.push(JSON.parse(options.body));return new Response(JSON.stringify(answers[bodies.length-1](bodies.at(-1))),{headers:{'content-type':'application/json'}});
 };
 try{
  const {missionModel}=modules({'@/lib/missions/store':{rpc:async(name,args)=>{ledger.push({name,args});
    return name==='mission_model_selection'?provider+':'+model:name==='mission_call_capacity'?{authorized:true,remainingTokens:120000,callsRemaining:9,routingCallsRemaining:9,metered:true}:name==='developer_bound_mission_authority'?null:true;}},
   '@/lib/orchestration/routing':{orchestrationChoices:async()=>[{provider:{name:provider},modelId:model,reasoning:'kept'}],orchestrationFailure:async()=>'model',ProviderAvailabilityError:class extends Error{}}})('@/lib/missions/model');
  const id=randomUUID(),lease=new Date(Date.now()+minutes*60_000).toISOString(),f=gameFixture();
  const claim={mission:{id:randomUUID(),project_id:randomUUID(),project_kind:'specification',objective:'A counter',status:'running',deadline:null,project_evidence:{projectProfile:'game',planRevision:true},team:[{id,config:{instructions:'Write'}}]},
   job:{id:randomUUID(),role:'compose',job_key:'compose',agent_id:id,instruction:'Write',payload:{},result:null,lease:randomUUID(),lease_until:lease,attempts:1}};
  const result=await missionModel(claim,'Return JSON','{"objective":"A counter"}','simulate',undefined,{game:f.game}).catch(error=>({error}));
  return {result,bodies,reserved:ledger.filter(l=>l.name==='reserve_mission_call').length,finished:new Set(ledger.filter(l=>l.name==='finish_mission_call').map(l=>l.args.p_call)).size};
 }finally{globalThis.fetch=previous;for(const [key,value] of Object.entries(keys))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}
const program=counterCheck+';check(specification)',usage={input_tokens:10,output_tokens:10,total_tokens:20};
const openai=(...output)=>()=>({id:'r',object:'response',status:'completed',output,usage});
const runs=(code,n=1)=>openai({type:'reasoning',id:'rs_'+n,encrypted_content:'sealed',summary:[]},{type:'function_call',id:'fc_'+n,name:'run_simulation',call_id:'c'+n,arguments:JSON.stringify({program:code})});
const says=text=>openai({type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]});

test('the writer runs its programs, reads their answers with its own thought, and then writes',async()=>{
 const {result,bodies,reserved,finished}=await step('openai',[runs('print(specification.game.rules.stateModel.initialState)'),runs(program,2),says('{"edits":[]}')]);
 assert.equal(result.text,'{"edits":[]}');assert.equal(result.simulationProgram,program);assert.deepEqual([reserved,finished],[3,3],'every request is admitted and recorded');
 for(const body of bodies){assert.equal(body.tools[0].name,'run_simulation');assert.equal(body.tool_choice,'auto');assert.deepEqual(body.include,['reasoning.encrypted_content']);assert.ok(body.reasoning);assert.equal(body.store,false);}
 const second=bodies[1].input;assert.equal(second.at(-3).encrypted_content,'sealed');assert.equal(second.at(-2).type,'function_call');assert.equal(JSON.parse(second.at(-1).output).printed,'{"count":0}');
 assert.match(bodies[2].input.at(-1).output,/browser/);assert.equal(JSON.parse(bodies[2].input.at(-1).output).runsLeft,6);
 // Every request only adds to the one before it, so the provider can read the rest from its cache.
 for(const [i,body] of bodies.slice(1).entries()){assert.equal(body.instructions,bodies[i].instructions);assert.deepEqual(body.tools,bodies[i].tools);assert.deepEqual(body.input.slice(0,bodies[i].input.length),bodies[i].input);}
});

test('the runs are counted, and a step without time for another one writes its answer',async()=>{
 const many=await step('openai',[...Array.from({length:8},(_,i)=>runs('1',i)),body=>{assert.equal(body.tool_choice,'none');assert.match(body.input.at(-1).output,/"runsLeft":0,"next":"No further run/);return says('{"edits":[]}')();}]);
 assert.equal(many.result.text,'{"edits":[]}');assert.equal(many.bodies.length,9);assert.equal(many.result.simulationProgram,undefined);
 const late=await step('openai',[body=>{assert.equal(body.tool_choice,'none');assert.match(body.instructions,/No run of run_simulation is possible/);return says('{"edits":[]}')();}],{minutes:6});
 assert.equal(late.result.text,'{"edits":[]}');
 const endless=await step('openai',Array.from({length:12},(_,i)=>runs('1',i)));assert.match(endless.result.error.message,/without an answer/);assert.equal(endless.bodies.length,10);
});

test('the other providers get the same tool in their own form',async()=>{
 const claude=await step('anthropic',[()=>({id:'m',stop_reason:'tool_use',content:[{type:'tool_use',id:'t1',name:'run_simulation',input:{program}}],usage:{input_tokens:5,output_tokens:5}}),()=>({id:'m2',stop_reason:'end_turn',content:[{type:'text',text:'{"edits":[]}'}],usage:{input_tokens:5,output_tokens:5}})]);
 assert.equal(claude.result.simulationProgram,program);assert.equal(claude.bodies[1].messages.at(-1).content[0].tool_use_id,'t1');assert.equal(claude.bodies[1].tools[0].name,'run_simulation');
 const google=await step('google',[()=>({responseId:'g',candidates:[{finishReason:'STOP',content:{role:'model',parts:[{functionCall:{name:'run_simulation',args:{program}}}]}}],usageMetadata:{totalTokenCount:9}}),()=>({responseId:'g2',candidates:[{finishReason:'STOP',content:{role:'model',parts:[{text:'{"edits":[]}'}]}}],usageMetadata:{totalTokenCount:9}})]);
 assert.equal(google.result.simulationProgram,program);assert.equal(google.bodies[1].contents.at(-1).parts[0].functionResponse.name,'run_simulation');assert.equal(google.bodies[0].generationConfig.responseMimeType,undefined);
});
