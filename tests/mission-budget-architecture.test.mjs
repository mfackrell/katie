import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
const native=createRequire(import.meta.url);
function modules(overrides={},globals={}){
 for(const [k,v] of Object.entries(overrides))if(k.startsWith('@/'))overrides[resolve(k.slice(2))]=v;
 const cache=new Map();
 const load=name=>{
  if(name in overrides)return overrides[name];
  if(!name.startsWith('/')&&!name.startsWith('.')&&!name.startsWith('@/'))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path in overrides)return overrides[path];
  if(path.endsWith('.mjs')||path.endsWith('.json'))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':path;
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  // Preserve injected test globals while using Node's ordinary JSON realm.
  const bindings={exports,require:n=>n.startsWith('.')?load(resolve(dirname(path),n)):load(n),process,structuredClone,Buffer,Date,JSON,console,Set,Map,URL,TextEncoder,AbortController,AbortSignal,fetch,Response,setTimeout,clearTimeout,...globals};
  vm.compileFunction(code,Object.keys(bindings),{filename:path})(...Object.values(bindings));
  return exports;
 };
 return load;
}
const original={CLAUDE_API_KEY:process.env.CLAUDE_API_KEY,GOOGLE_API_KEY:process.env.GOOGLE_API_KEY};
test('short deliverable comparisons reserve a complete bounded verdict without reducing blind assessment or long reviews',()=>{
 const {missionOutputLimit}=modules()('@/lib/missions/request-budget');const c={mission:{objective:'Deliver a report at most 1200 words.'},job:{role:'review',payload:{}}};
 assert.equal(missionOutputLimit(c,'Independent assessment:\ncriteria'),6000);assert.equal(missionOutputLimit(c,'AUTHORITATIVE_USER_TURNS:\nsource'),5000);
 c.mission.objective='Deliver an unrestricted technical audit.';assert.equal(missionOutputLimit(c,'Independent assessment:\ncriteria'),10000);
});
test.before(()=>{process.env.CLAUDE_API_KEY='fixture-only';process.env.GOOGLE_API_KEY='fixture-only';});
test.after(()=>{for(const [k,v]of Object.entries(original))if(v===undefined)delete process.env[k];else process.env[k]=v;});
const unusedOpenAI={__esModule:true,default:class {constructor(){throw Error('No OpenAI inference in this fixture');}}};
const pick=(provider,model='selected-model')=>({provider:{name:provider},modelId:model,reasoning:'Task-ranked selection'});
const request={model:'selected-model',instructions:'Original complete instructions',input:[{role:'user',content:'The unchanged candidate'}],max_output_tokens:16000,text:{format:{type:'json_schema',schema:{type:'object'}}},tools:[{type:'function',name:'calculate',parameters:{type:'object'}}]};
const claude=text=>({content:[{type:'text',text}],stop_reason:'end_turn',usage:{input_tokens:20,output_tokens:10}});
const gemini=text=>({candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{totalTokenCount:30}});

test('native counters use the identical system, schema and tools without starting inference',async()=>{
 for(const provider of ['anthropic','google']){
  const calls=[];
  const load=modules({'openai':unusedOpenAI},{fetch:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return new Response(JSON.stringify(url.includes('count')?(provider==='anthropic'?{input_tokens:412}:{totalTokens:412}):(provider==='anthropic'?claude('ok'):gemini('ok'))));}});
  const client=load('@/lib/orchestration/bounded-provider').boundedProvider(pick(provider));
  assert.equal((await client.post('/responses/input_tokens',{body:request,timeout:5000})).input_tokens,412);
  assert.equal(calls.length,1);assert.match(calls[0].url,/count_tokens|countTokens/);
  await client.responses.create(request,{timeout:5000});
  const counted=provider==='anthropic'?calls[0].body:calls[0].body.generateContentRequest;
  const dispatched=calls[1].body;
  for(const field of provider==='anthropic'?['system','messages','tools']:['systemInstruction','contents','tools'])assert.deepEqual(counted[field],dispatched[field]);
  if(provider==='anthropic')assert.equal(counted.max_tokens,undefined);
 }
});

test('counting failure remains conservative and does not remove live-research tools',async()=>{
 const calls=[];
 const load=modules({'openai':unusedOpenAI},{fetch:async(url,init)=>{calls.push(JSON.parse(init.body));return new Response(JSON.stringify(claude('finding')));}});
 const client=load('@/lib/orchestration/bounded-provider').boundedProvider(pick('anthropic'));
 const research={...request,tools:[{type:'web_search'}]};
 await assert.rejects(client.post('/responses/input_tokens',{body:research,timeout:5000}),/search token count unavailable/);
 assert.equal(calls.length,0);
 await client.responses.create(research,{timeout:5000});assert.equal(calls[0].tools[0].max_uses,4);
 await client.responses.create({...research,max_tool_calls:2},{timeout:5000});assert.equal(calls[1].tools[0].max_uses,2);
});

function fixture({counts=[10000,10000],failFirst=false,remaining=120000,authorized=true,capacity}={}){
 const events=[],inferences=[],reservations=[],checkpoints=[];let used=0,actual=0,routes=0,denials=0;
 const perCall=new Map();
 const choices=[pick('anthropic','preferred'),pick('google','next-compatible')];
 const c={mission:{id:'mission',project_id:'project',project_kind:'specification',project_evidence:{projectProfile:'game'},objective:'Original game requirements',team:[{id:'agent',config:{research:true}}],deadline:new Date(Date.now()+600000).toISOString()},job:{id:'job',agent_id:'agent',role:'compose',instruction:'Write the complete specification',lease:'lease',lease_until:new Date(Date.now()+360000).toISOString(),payload:{}}};
 const load=modules({
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>{assert.ok(['benchmark_full_project_bindings','project_continuation_authorizations'].includes(table));const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;}})},
  '@/lib/providers':{getAvailableProviders:()=>assert.fail('Legacy routing owns provider selection')},
  'openai':unusedOpenAI,'openai/helpers/zod':{zodTextFormat:()=>({})},
  '@/lib/projects/contract':{projectPlanSchema:{omit:()=>({})}},
  [resolve('scripts/project-game-rules.mjs')]:{GAME_RULE_CATEGORIES:['setup','action']},
  '@/lib/missions/types':{DEFAULT_WORK_OUTPUT_TOKENS:3000,RESEARCH_TOOL_TOKENS_PER_CALL:8000,planSchema:{},calculate:()=>{throw Error('not used');}},
  '@/lib/orchestration/routing':{orchestrationChoices:async input=>{routes++;events.push({kind:'route',planning:input.planning});return choices;},orchestrationFailure:async()=> 'provider'},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   events.push({kind:name,...args});
   if(name==='project_provider_mode')return false;
   if(name==='developer_bound_mission_authority')return null;
   if(name==='reserve_mission_call'){
    if(!authorized||used+args.p_tokens>remaining){denials++;return false;}
    used+=args.p_tokens;reservations.push(args);perCall.set(args.p_call,{reserved:args.p_tokens,settled:false});return true;
   }
   if(name==='mission_call_capacity')return{authorized,remainingTokens:remaining-used,callsRemaining:10,routingCallsRemaining:20};
   if(name==='specification_call_capacity'&&capacity!==undefined)return capacity;
   if(name==='finish_mission_call'){
    const prior=perCall.get(args.p_call);if(!prior||prior.settled)return true;prior.settled=true;
    if(args.p_tokens!==null){used+=args.p_tokens-prior.reserved;actual+=args.p_tokens;}return true;
   }
   if(name==='checkpoint_mission_review_model'){checkpoints.push(args);c.job.payload.reviewModelCheckpoint={hash:args.p_hash,response:args.p_response};return true;}
   throw Error('Unexpected RPC '+name);
  }}
 },{fetch:async(url,init)=>{
   const body=JSON.parse(init.body);
   if(url.includes('count_tokens'))return new Response(JSON.stringify({input_tokens:counts[0]}));
   if(url.includes('countTokens'))return new Response(JSON.stringify({totalTokens:counts[1]}));
   inferences.push({url,body});
   if(failFirst&&inferences.length===1)throw Error('Request timed out');
   return new Response(JSON.stringify(url.includes('anthropic')?claude('Saved result'):gemini('Saved result')));
 }});
 return{c,call:load('@/lib/missions/model').missionModel,events,inferences,reservations,checkpoints,used:()=>used,actual:()=>actual,routes:()=>routes,denials:()=>denials};
}

test('timeout reservation stays charged but accurate next-provider counting leaves fallback capacity',async()=>{
 const h=fixture({failFirst:true,remaining:120000-12523});
 const result=await h.call(h.c,'Write complete JSON','e'.repeat(24000));
 assert.equal(result.provider,'google');assert.equal(h.inferences.length,2);
 assert.equal(h.reservations[0].p_tokens,10000+256+16000);
 assert.equal(h.used(),h.reservations[0].p_tokens+30,'unknown first call was not refunded');
 assert.equal(h.actual(),30);assert.equal(h.events.find(e=>e.kind==='route').planning,true);
});

test('a plan without a game is requested with more output only where usage is recorded, and exactly that is reserved',async()=>{
 const limited={authorized:true,remainingTokens:118000,stageRemainingTokens:30000,callsRemaining:9,routingCallsRemaining:9},metered=room=>({...limited,metered:true,remainingTokens:room,stageRemainingTokens:room});
 for(const role of ['compose','revise'])for(const [capacity,output] of [[metered(60000),12000],[metered(19000),8744],[metered(16256),6000],[limited,6000],[{...limited,remainingTokens:900000,stageRemainingTokens:900000},6000]]){
  const h=fixture({capacity});h.c.job.role=role;h.c.mission.project_evidence={projectProfile:'software',specificationBudget:{version:1}};
  await h.call(h.c,'Write complete JSON','Evidence');
  assert.deepEqual([h.inferences.map(i=>i.body.max_tokens),h.reservations.map(r=>r.p_tokens)],[[output],[10000+256+output]],role+JSON.stringify(capacity));
 }
 // Fewer than the 6,000 tokens it always had are not asked for: the allowance refuses the request as before.
 const h=fixture({capacity:{...limited,stageRemainingTokens:16255}});h.c.mission.project_evidence={projectProfile:'software',specificationBudget:{version:1}};
 await assert.rejects(h.call(h.c,'Write complete JSON','Evidence'),/No eligible model request fits/);assert.equal(h.inferences.length,0);
 // A mission without stages has no capacity of a stage, and keeps its 6,000.
 const old=fixture({capacity:null});old.c.mission.project_evidence={projectProfile:'software'};
 await old.call(old.c,'Write complete JSON','Evidence');assert.equal(old.inferences[0].body.max_tokens,6000);
});

test('one unaffordable candidate is skipped without inference; next compatible model may fit',async()=>{
 const h=fixture({counts:[60000,2000],remaining:30000});
 const result=await h.call(h.c,'Write complete JSON','Evidence');
 assert.equal(result.provider,'google');assert.equal(h.denials(),1);assert.equal(h.inferences.length,1);
 assert.equal(h.reservations.length,1);assert.equal(h.reservations[0].p_model,'google:next-compatible');
});

test('lost authorization stops fallback and creates no provider spend',async()=>{
 const h=fixture({authorized:false});await assert.rejects(h.call(h.c,'Write','Evidence'),/no longer authorized/);
 assert.equal(h.inferences.length,0);assert.equal(h.denials(),1);
});

test('completed draft-blind contract is checkpointed and reused only for identical source input',async()=>{
 const h=fixture();h.c.job.role='review';
 const input='AUTHORITATIVE_USER_TURNS:\nOriginal source';
 await h.call(h.c,'Independent contract',input);
 assert.equal(h.checkpoints.length,1);const first=h.inferences.length;
 await h.call(h.c,'Independent contract',input);assert.equal(h.inferences.length,first);assert.equal(h.routes(),1);
 await h.call(h.c,'Independent contract',input+' corrected');assert.equal(h.inferences.length,first+1);assert.equal(h.routes(),2);
});

test('long-draft timeout is bounded by the original worker lease and one shared wall-clock window',()=>{
 const load=modules({'@/lib/missions/store':{}});const budget=load('@/lib/missions/request-budget');
 const now=Date.now(),claim={mission:{deadline:new Date(now+7200000).toISOString()},job:{lease_until:new Date(now+360000).toISOString()}};
 const deadline=budget.missionExecutionDeadline(claim,now);assert.equal(deadline,now+240000);
 assert.equal(budget.missionAttemptTimeout(deadline,16000,now),180000);
 assert.equal(budget.missionAttemptTimeout(deadline,12000,now),180000);
 assert.equal(budget.missionAttemptTimeout(deadline,16000,now+200000),35000);
 assert.equal(budget.missionExecutionDeadline(claim,now+200000),deadline,'second call cannot reset the worker clock');
});


test('review and execution use the same separate request envelopes without dropping evidence',()=>{
 const budget=modules({'@/lib/missions/store':{}})('@/lib/missions/request-budget');
 assert.equal(budget.fitsMissionEnvelope('i'.repeat(30000),'c'.repeat(30000)),true);
 assert.equal(budget.fitsMissionEnvelope('i'.repeat(48001),'candidate'),false);
 assert.equal(budget.fitsMissionEnvelope('instruction','c'.repeat(48001)),false);
 const worker=readFileSync('lib/missions/worker.ts','utf8');
 const model=readFileSync('lib/missions/model.ts','utf8');
 assert.match(worker,/fitsMissionEnvelope\(reviewFrame,reviewInput,missionInputLimit\(claim\)\)/);
 assert.match(model,/fitsMissionEnvelope\(instruction,input,missionInputLimit\(claim\)\)/);
 assert.match(worker,/const decision=parseJSON\(checked.text\);\s*const evaluated=validateAnswerReview\(decision,assessment,projectReview\?PROJECT_ACCEPTANCE_IDS:undefined\)/);
});

test('read-only repository final stages retain complete 53K review evidence within a counted 96K envelope',()=>{
 const budget=modules({'@/lib/missions/store':{}})('@/lib/missions/request-budget');
 const claim={mission:{objective:'Audit the connected repository read-only; do not modify it.',repository_id:'saved-repository'},job:{role:'review'}};
 for(const role of ['compose','review','revise']){
  claim.job.role=role;const limit=budget.missionInputLimit(claim);
  assert.equal(limit,96000);assert.equal(budget.fitsMissionEnvelope('i'.repeat(9523),'e'.repeat(53146),limit),true);
  assert.equal(budget.fitsMissionEnvelope('instruction','e'.repeat(96001),limit),false);
 }
 claim.job.role='work';assert.equal(budget.missionInputLimit(claim),48000);
 claim.job.role='review';claim.mission.repository_id=null;assert.equal(budget.missionInputLimit(claim),48000);
 claim.mission.repository_id='saved';claim.mission.objective='Implement an application.';assert.equal(budget.missionInputLimit(claim),48000);
 claim.mission.repository_id=null;claim.mission.objective='Audit operational workflows using saved execution records.';assert.equal(budget.missionInputLimit(claim),96000);
});

test('native correction effort is counted and dispatched identically without changing tools',async()=>{
 for(const [provider,model] of [['anthropic','claude-sonnet-5'],['google','gemini-3.7-flash']]){
  const calls=[],load=modules({'openai':unusedOpenAI},{fetch:async(url,init)=>{calls.push(JSON.parse(init.body));return new Response(JSON.stringify(url.includes('count')?(provider==='anthropic'?{input_tokens:40}:{totalTokens:40}):(provider==='anthropic'?claude('ok'):gemini('ok'))));}});
  const c=load('@/lib/orchestration/bounded-provider').boundedProvider(pick(provider,model)),r={...request,model,executionEffort:'low'};
  await c.post('/responses/input_tokens',{body:r,timeout:5000});await c.responses.create(r,{timeout:5000});
  const counted=provider==='anthropic'?calls[0]:calls[0].generateContentRequest;
  if(provider==='anthropic'){assert.equal(calls[1].output_config.effort,'low');assert.deepEqual(counted.output_config,calls[1].output_config);}else{assert.equal(calls[1].generationConfig.thinkingConfig.thinkingLevel,'LOW');assert.deepEqual(counted.generationConfig,calls[1].generationConfig);}
  assert.deepEqual(counted.tools,calls[1].tools);assert.equal(calls[1].executionEffort,undefined);
 }
});

test('native review grammar uses identical schemas for counting and inference and retains tools',async()=>{
 for(const [provider,model] of [['anthropic','claude-opus-5-5'],['google','gemini-3.7-pro']]){
  const calls=[],load=modules({'openai':unusedOpenAI},{fetch:async(url,init)=>{calls.push(JSON.parse(init.body));return new Response(JSON.stringify(url.includes('count')?(provider==='anthropic'?{input_tokens:40}:{totalTokens:40}):(provider==='anthropic'?claude('{}'):gemini('{}'))));}});
  const c=load('@/lib/orchestration/bounded-provider').boundedProvider(pick(provider,model));
  for(const phase of ['assessment','comparison','source']){
   const format=load('@/lib/missions/review-format').missionReviewFormat(phase),r={...request,model,text:{format},executionEffort:'low'};
   await c.post('/responses/input_tokens',{body:r,timeout:5000});await c.responses.create(r,{timeout:5000});
   const counted=provider==='anthropic'?calls.at(-2):calls.at(-2).generateContentRequest,generated=calls.at(-1);
   const config=provider==='anthropic'?'output_config':'generationConfig';assert.deepEqual(counted[config],generated[config]);
   assert.deepEqual(provider==='anthropic'?generated.output_config.format.schema:generated.generationConfig.responseJsonSchema,JSON.parse(JSON.stringify(format.schema)));assert.deepEqual(counted.tools,generated.tools);
   assert.equal(format.schema.additionalProperties,false);assert.ok(format.schema.required.length>0);
  }
 }
});

test('adding a strict review format invalidates an older unconstrained checkpoint',async()=>{
 const h=fixture();h.c.job.role='review';const input='AUTHORITATIVE_USER_TURNS:\nOriginal source';
 await h.call(h.c,'Independent contract',input);const first=h.inferences.length;
 await h.call(h.c,'Independent contract',input,'none','assessment');assert.equal(h.inferences.length,first+1);
 await h.call(h.c,'Independent contract',input,'none','assessment');assert.equal(h.inferences.length,first+1);
});

test('bounded routing excludes variants needing background execution while retaining synchronous alternatives',()=>{
 const {boundedModelSupported}=modules()('@/lib/orchestration/request-rejection');
 for(const model of ['gpt-5-pro-2025-10-06','gpt-5.2-pro','gpt-5.5-pro','o3-pro','o3-deep-research-2025-06-26'])assert.equal(boundedModelSupported('openai',model),false);
 for(const [provider,model] of [['openai','gpt-5.6-sol'],['openai','gpt-5.4-mini'],['anthropic','claude-opus-5-5'],['google','gemini-3.7-pro'],['grok','grok-4.7']])assert.equal(boundedModelSupported(provider,model),true);
});
