import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import pg from 'pg';
import ts from 'typescript';

// Every decision of a lead and every version of a plan that OpenAI's model wrote had been answered without any thought,
// because the request named no effort. A step of a project whose usage is recorded and no limit now thinks first: its
// request asks for it, has room for it beside the text, and its lease leaves the time. Every other request is unchanged.
const native=createRequire(import.meta.url);
function modules(overrides){
 for(const [name,value] of Object.entries(overrides))if(name.startsWith('@/'))overrides[resolve(name.slice(2))]=value;
 const cache=new Map(),load=name=>{
  if(name in overrides)return overrides[name];
  if(!/^(?:\/|\.|@\/)/.test(name))return native(name);
  let path=name.startsWith('@/')?resolve(name.slice(2)):resolve(name);
  if(path in overrides)return overrides[path];
  if(/\.(?:mjs|json)$/.test(path))return native(path);
  if(!path.endsWith('.ts'))path=existsSync(path+'.ts')?path+'.ts':path;
  if(cache.has(path))return cache.get(path);
  const exports={};cache.set(path,exports);
  const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const bindings={exports,require:n=>load(n.startsWith('.')?resolve(dirname(path),n):n),process,structuredClone,Buffer,Date,JSON,console:{...console,info(){},warn(){}},Set,Map,URL,TextEncoder,AbortController,AbortSignal,fetch,Response,setTimeout,clearTimeout};
  vm.compileFunction(code,Object.keys(bindings),{filename:path})(...Object.values(bindings));
  return exports;
 };
 return load;
}
const MINUTE=60000,limited={authorized:true,remainingTokens:120000,callsRemaining:9,routingCallsRemaining:9},recorded={...limited,metered:true};
/** One step of a mission, with a provider that only notes what it is asked. `cut`: the texts of the answers that end at their limit. */
function step({kind='management',role='work',capacity=recorded,provider='openai',model='gpt-5.3-codex',counted=10000,payload={},evidence={},minutes=12,bound=false,cut=[],refuses=false,remark=null,before=null,answer='{"commands":[]}',tools='none',trial=false,benchmark=false,continuation=false}={}){
 const seen={counts:[],requests:[],reserved:[]},now=Date.now();
 const claim={mission:{id:'mission',project_id:'project',project_kind:kind,project_evidence:{projectProfile:'software',specificationBudget:{version:1},...evidence},objective:'Deliver the outcome',team:[{id:'agent',config:{research:true}}],deadline:new Date(now+120*MINUTE).toISOString()},
  job:{id:'job',job_key:role,agent_id:'agent',role,instruction:'Do the work',lease:'lease',lease_until:new Date(now+minutes*MINUTE).toISOString(),payload,result:before}};
 class OpenAI{
  async post(_path,{body}){seen.counts.push(body);if(!counted)throw Error('Count unavailable');return {input_tokens:counted};}
  responses={create:async(body,{timeout})=>{seen.requests.push({...body,timeout});if(refuses&&body.reasoning)throw Object.assign(Error("400 Unsupported parameter: 'reasoning.effort' is not supported with this model."),{status:400,code:'unsupported_parameter',param:'reasoning.effort'});const short=cut[seen.requests.length-1];
   const message=(phase,text)=>({type:'message',phase,content:[{type:'output_text',text}]});
   if(remark!==null)return {id:'resp',_request_id:'req',service_tier:'default',status:'completed',usage:{total_tokens:30},output:[{type:'reasoning',summary:[]},message('commentary',remark),message('final_answer',answer)],output_text:remark+answer};
   return {id:'resp',_request_id:'req',service_tier:'default',output:[],usage:{total_tokens:30,input_tokens:20,output_tokens:10},
    ...(short===undefined?{status:'completed',output_text:answer}:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output_text:short})};}};
 }
 const load=modules({openai:{__esModule:true,default:OpenAI},'openai/helpers/zod':{zodTextFormat:()=>({type:'json_schema'})},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>{const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:continuation&&table==='project_continuation_authorizations'?{allowed_models:['openai:gpt-5.6-sol']}:null,error:null})};return q;}})},
  '@/scripts/benchmark/full-project-gate.mjs':{loadFullBenchmarkBinding:async()=>benchmark?{model:'gpt-5.3-codex',baseline_sha:'0015bcdb8ac9ad94b7c74d1a4cd76737903b1319'}:null},
  '@/lib/providers':{getAvailableProviders:()=>[{name:'openai',listModels:async()=>['gpt-5.4']}]},'@/lib/projects/organization':{executiveChoices:async choices=>choices},'@/lib/projects/contract':{projectPlanSchema:{omit:()=>({})}},
  '@/lib/orchestration/routing':{orchestrationChoices:async()=>[{provider:{name:provider},modelId:model,reasoning:'Task-ranked selection'}],orchestrationFailure:async()=>'provider'},
  '@/lib/missions/store':{rpc:async(name,args)=>{
   if(name==='mission_call_capacity'||name==='specification_call_capacity'){const room=typeof capacity==='function'?capacity(seen.requests.length,name):capacity;if(room instanceof Error)throw room;return name==='mission_call_capacity'?room:{...room,stageRemainingTokens:room.remainingTokens};}
   if(name==='reserve_mission_call'||name==='benchmark_reserve_mission_call'&&!args.p_routing)seen.reserved.push(args.p_tokens);
   return name==='project_provider_mode'?trial:name==='developer_bound_mission_authority'?bound?{bound:true,live:true,model}:null:true;}}});
 const own={OPENAI_API_KEY:'fixture-only',XAI_API_KEY:'fixture-only',KATIE_NATIVE_BENCHMARK_DISPATCH:'enabled',KATIE_FULL_BENCHMARK_DISPATCH:'enabled',KATIE_BENCHMARK_PAID_EXECUTION:'enabled'},keys=Object.fromEntries(Object.keys(own).map(key=>[key,process.env[key]]));
 let result;
 return {seen,claim,text:()=>result.text,budget:load('@/lib/missions/request-budget'),async run(format,input='Evidence'){
  Object.assign(process.env,own);
  try{result=await load('@/lib/missions/model').missionModel(claim,'Answer in JSON',input,tools,format);}
  finally{for(const [key,value] of Object.entries(keys))if(value===undefined)delete process.env[key];else process.env[key]=value;}
  assert.equal(seen.requests.length,cut.length+1+Number(refuses));
  const asked=seen.requests.map((request,index)=>({effort:request.reasoning?.effort??null,output:request.max_output_tokens,reserved:seen.reserved[index],seconds:Math.round(request.timeout/1000),counted:seen.counts[index]?.reasoning?.effort??null}));
  if(asked.at(-1).effort)assert.equal(result.requestedExecutionEffort,asked.at(-1).effort,'the result says how much it was thought through');
  return cut.length||refuses?asked:asked[0];
 }};
}

test('a decision, a plan, a review and a report are thought through, with the room and the time that takes',async()=>{
 const think=(effort,output,seconds)=>({effort,output,reserved:10256+output,seconds,counted:effort});
 assert.deepEqual(await step().run(),think('medium',3000+12000,290),'the decision of a lead');
 assert.deepEqual(await step({kind:'organization_work'}).run(),think('medium',3000+12000,290),'work that a lead ordered');
 for(const role of ['compose','revise'])assert.deepEqual(await step({kind:'specification',role}).run(),think('medium',12000+12000,290),role+' of a plan');
 assert.deepEqual(await step({kind:'specification',role:'compose',evidence:{projectProfile:'game'}}).run(),think('medium',16000+12000,290),'the plan of a game');
 assert.deepEqual(await step({kind:'specification',role:'review'}).run('assessment'),think('medium',5000+12000,290),'a review');
 for(const [payload,evidence] of [[{revisionPatchBaseHash:'saved'}],[{specificationPatchBaseHash:'saved'},{projectProfile:'game',specificationBudget:{version:2}}]])
  assert.deepEqual(await step({kind:'specification',role:'revise',payload,evidence}).run(),think('low',3000+4000,290),'a few named corrections');
 for(const model of ['gpt-6.2-sol','gpt-6-astra','gpt-10-sol','o5'])assert.equal((await step({model}).run()).effort,'medium',model);
 // The report about a coded package, its review and the final assessment have their own ledger and one fixed model.
 for(const kind of ['development','assessment'])for(const [role,format,text] of [['compose',undefined,6000],['review','comparison',5000]])
  assert.deepEqual(await step({kind,role,bound:true,answer:'{"deliverable":"The report","composerNotes":""}'}).run(format),think('medium',text+12000,290),kind+' '+role);
});

test('an answer that uses its whole room is back before its request ends, so that it is repeated and not lost',async()=>{
 // Measured: gpt-6.2-sol writes 60 to 77 tokens a second, gpt-5.3-codex 95 to 124. A plan is the longest text.
 const seconds=async(options,format,speed)=>{const asked=await step(options).run(format);assert.ok(asked.output/speed<asked.seconds,`${JSON.stringify(options)}: ${asked.output} tokens take ${Math.round(asked.output/speed)} s, the request ends after ${asked.seconds}`);};
 const report='{"deliverable":"The report","composerNotes":""}';
 await seconds({model:'gpt-6.2-sol'},undefined,65);await seconds({kind:'organization_work',model:'gpt-6.2-sol'},undefined,65);
 await seconds({kind:'specification',role:'review',model:'gpt-6.2-sol'},'comparison',65);
 await seconds({kind:'research',role:'compose',model:'gpt-6.2-sol',answer:report},undefined,65);
 await seconds({kind:'specification',role:'revise',model:'gpt-6.2-sol',payload:{specificationPatchBaseHash:'saved'}},undefined,65);
 for(const kind of ['development','assessment'])for(const [role,format] of [['compose',undefined],['review','comparison']])await seconds({kind,role,bound:true,answer:report},format,65);
 await seconds({kind:'specification',role:'compose'},undefined,100);await seconds({kind:'specification',role:'compose',evidence:{projectProfile:'game'}},undefined,100);
});

test('an answer that was cut off is repeated once with the same room and less thought',async()=>{
 const asked=async options=>(await step(options).run()).map(({effort,output})=>[effort,output]);
 assert.deepEqual(await asked({cut:['{"comm']}),[['medium',15000],['low',24000]],'a decision');
 assert.deepEqual(await asked({cut:['']}),[['medium',15000],['low',24000]],'the thought took all the room');
 assert.deepEqual(await asked({kind:'specification',role:'compose',cut:['{"name":"Pl']}),[['medium',24000],['low',24000]],'a plan has the whole room for its text at once');
 assert.deepEqual(await asked({kind:'specification',role:'compose',evidence:{projectProfile:'game'},cut:['{"name":"Pl']}),[['medium',28000],['low',28000]],'the plan of a game');
 await assert.rejects(asked({kind:'specification',role:'compose',cut:['{"name":"Pl','{"name":"Pla']}),/incomplete/,'a second cut is not repeated again');
 assert.deepEqual(await asked({kind:'research',role:'compose',cut:['{"deliv'],answer:'{"deliverable":"The report","composerNotes":""}'}),[['medium',18000],['low',24000]],'a report');
 // Without a thought the repetition of a text that had the whole room would end at the same place.
 assert.deepEqual(await asked({capacity:limited,cut:['{"comm']}),[[null,3000],[null,6000]],'where usage is a limit');
 await assert.rejects(asked({kind:'specification',role:'compose',capacity:limited,evidence:{projectProfile:'game',specificationBudget:{version:0}},cut:['{"name":"Pl']}),/incomplete/);
});

test('the repetition never has less room for its text than the answer had, and asks for no more than the call can hold',async()=>{
 const silent=before=>(asked,name)=>asked<before||name==='specification_call_capacity'?recorded:Error('Mission state operation failed');
 const again=async(options,input)=>{const [,second]=await step(options).run(undefined,input);return second;};
 assert.equal((await again({kind:'specification',role:'compose',evidence:{projectProfile:'game'},cut:['{"name":"Pl'],capacity:silent(1)})).output,16000,'the plan of a game, and nobody says any more how much room there is');
 assert.equal((await again({cut:['{"comm'],capacity:silent(1)})).output,6000,'a decision');
 // Without a count of the provider every byte is taken for a token. The first request found room for its thought.
 const evidence={organizationNodeId:'node'},payload={organizationNodeId:'node'},input='é'.repeat(54000);
 const long=await again({cut:[''],counted:0,evidence,payload},input);
 assert.ok(long.reserved<=120000&&long.output>=3000,JSON.stringify(long));
});

test('a model that does not take the setting is asked without it, in the same call',async()=>{
 for(const options of [{},{bound:true,kind:'development',role:'compose',answer:'{"deliverable":"The report","composerNotes":""}'}]){
  const other=step({...options,refuses:true}),asked=await other.run();
  assert.deepEqual(asked.map(({effort})=>effort),['medium',null]);assert.equal(other.seen.reserved.length,1);
 }
});

test('a remark that a thinking model sends before its answer is no part of the answer',async()=>{
 const decision=step({remark:'I compare the two offers first.'});await decision.run();
 assert.equal(decision.text(),'{"commands":[]}');
 const report=step({kind:'research',role:'compose',remark:'{"deliverable":"Working on it","composerNotes":""}',answer:'{"deliverable":"The report","composerNotes":""}'});await report.run();
 assert.equal(report.text(),'The report');
});

test('an attempt after an answer that did not come in time thinks less; any other second attempt does not',async()=>{
 for(const options of [{},{kind:'specification',role:'compose'}]){
  assert.equal((await step({...options,before:{detail:'Request timed out.',diagnostic:{stage:'work'}}}).run()).effort,'low');
  assert.equal((await step({...options,before:{detail:'Invalid project specification: a browser step is missing'}}).run()).effort,'medium');
 }
});

test('an answer that broke off is asked for again in fewer words, in the same attempt and in the next one',async()=>{
 const told=async(options,format)=>{const other=step(options);await other.run(format).catch(error=>assert.match(error.message,/incomplete/));return other.seen.requests.map(({instructions})=>/broke off before its end[^]*clearly shorter/.test(instructions));};
 const before={detail:'Model output incomplete: incomplete',incompleteReason:'max_output_tokens',partialText:'{"comm'};
 for(const options of [{},{kind:'research',role:'compose',answer:'{"deliverable":"The report","composerNotes":""}'},{kind:'specification',role:'compose'}]){
  assert.deepEqual(await told({...options,cut:['{"comm']}),[false,true]);
  assert.deepEqual(await told({...options,before,cut:['{"comm','{"comm']}),[true,true]);
  assert.deepEqual(await told({...options,before:{detail:'Invalid project specification: a browser step is missing'}}),[false]);
 }
 assert.deepEqual(await told({kind:'assessment',role:'review',bound:true,before,answer:'{}'},'comparison'),[true],'the final review');
 assert.deepEqual(await told({kind:'specification',role:'revise',payload:{revisionPatchBaseHash:'saved'},before}),[false],'a few named corrections go on from their saved part');
 assert.deepEqual(await told({capacity:limited,before,cut:['{"comm']}),[false,false],'where usage is a limit');
});

test('no other request changes, and a question that is not answered changes none either',async()=>{
 const as=async(output,options,format)=>{const {effort,counted,...asked}=await step(options).run(format);assert.deepEqual([effort,counted,asked.output,asked.reserved],[null,null,output,10256+output],JSON.stringify(options));};
 await as(3000,{capacity:limited});await as(3000,{capacity:Error('Mission state operation failed')});await as(3000,{capacity:null});
 await as(6000,{kind:'specification',role:'compose'},'source_selection');
 for(const model of ['gpt-4.1','gpt-5-chat-latest','gpt-6-chat'])await as(3000,{model});
 // Requests with tools, a provider-controlled trial, the full benchmark and the signed continuation of Task 4A, each although the project is covered.
 for(const options of [{kind:'research',tools:'research'},{kind:'research',tools:'calculate'},{trial:true},{benchmark:true},{continuation:true}]){
  const other=step(options);await other.run().catch(error=>assert.match(error.message,/no cited live sources/));
  assert.deepEqual([other.seen.requests[0].reasoning,other.seen.requests[0].max_output_tokens],[undefined,3000],JSON.stringify(options));
 }
 const other=step({provider:'grok',model:'grok-4.7',counted:0}),asked=await other.run();
 assert.deepEqual([asked.effort,asked.output],[null,3000],'another provider decides about its thought itself');
});

test('the thought never takes the room of the text and never makes a request larger than one call may be',async()=>{
 for(const [remainingTokens,output] of [[10256+3000+12000,15000],[10256+3000+2000,5000],[10256+3000+1999,3000],[10256+3000,3000]]){
  const asked=await step({capacity:{...recorded,remainingTokens}}).run();
  assert.deepEqual([asked.output,asked.effort,asked.reserved],[output,output>3000?'medium':null,10256+output]);
 }
 // Without a count of the provider every byte is taken for a token, so a long request has no room left beside its text.
 const long=step({kind:'specification',role:'revise',counted:0}),asked=await long.run(undefined,'e'.repeat(95000));
 assert.ok(asked.reserved<=120000&&asked.output>=6000,JSON.stringify(asked));
});

test('the lease says how long a step may take, the route lives as long, and a second request does not start the clock again',async()=>{
 const {budget}=step(),now=Date.now(),claim=minutes=>({mission:{deadline:new Date(now+120*MINUTE).toISOString()},job:{lease_until:minutes===null?null:new Date(now+minutes*MINUTE).toISOString()}});
 assert.deepEqual([6,12,60,null].map(minutes=>(budget.missionExecutionDeadline(claim(minutes),now)-now)/MINUTE),[4,10,10,4]);
 assert.equal(budget.missionExecutionDeadline(claim(12),now+5*MINUTE),now+10*MINUTE);
 assert.equal(budget.missionExecutionDeadline({...claim(12),mission:{deadline:new Date(now+3*MINUTE).toISOString()}},now),now+3*MINUTE-5000);
 assert.deepEqual([3000,11999,12000,16000].map(tokens=>budget.missionAttemptTimeout(now+10*MINUTE,tokens,now)/1000),[90,90,180,180]);
 assert.deepEqual([3000,16000].map(tokens=>budget.missionAttemptTimeout(now+10*MINUTE,tokens,now,true)/1000),[290,290]);
 assert.equal(budget.missionAttemptTimeout(now+MINUTE,3000,now,true),55000);
 // A step that was claimed before the lease was longer ends two minutes before its own lease, however long its answer is.
 const {seconds:left}=await step({kind:'specification',role:'compose',minutes:6}).run();assert.ok(left<=235&&left>100,left+' seconds');
 const seconds=Number(readFileSync('app/api/internal/missions/run/route.ts','utf8').match(/^export const maxDuration=(\d+);$/m)[1]);
 const leases=[...sql.matchAll(/interval '(\d+) minutes'/g)].map(m=>Number(m[1])*60);
 assert.equal(seconds,Math.max(...leases),'no step is ended by the route before its lease, and none outlives it');
});

const folder=new URL('../supabase/migrations/',import.meta.url),files=readdirSync(folder).sort(),text=file=>readFileSync(new URL(file,folder),'utf8');
const own=files.filter(file=>file.endsWith('_a_step_has_time_to_think.sql')),sql=own.length===1?text(own[0]):'';
test('a step that thinks is leased for twelve minutes; every other one and a coding run keep their six',{timeout:120000},async()=>{
 assert.equal(own.length,1);
 const bin=process.env.KATIE_TEST_PG_BIN||['/usr/lib/postgresql/16/bin','/usr/lib/postgresql/17/bin','/tmp/katie-pg-bin'].find(path=>existsSync(join(path,'initdb')));
 assert.ok(bin,'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
 const dir=mkdtempSync(join(tmpdir(),'thinking-time-pg-')),data=join(dir,'data'),port=Number(process.env.KATIE_TEST_PG_PORT??55619);
 const run=(name,args)=>{const result=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:60000});assert.equal(result.status,0,(result.stderr||'')+(existsSync(join(dir,'log'))?readFileSync(join(dir,'log'),'utf8'):''));};
 let started=false,db=null;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',join(dir,'log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);started=true;
  db=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await db.connect();
  // The claim, reduced to the statement that sets the oldest ready assignment running.
  const claim=lease=>`create or replace function public.claim_mission_work_release_epoch(p_release text,p_epoch bigint,p_deployment text) returns jsonb language plpgsql set search_path to 'public' as $function$
   declare j mission_assignments;
   begin
    select a.* into j from mission_assignments a where a.status in ('queued','waiting_external') order by a.id limit 1;
    update mission_assignments set status='running',lease=gen_random_uuid(),${lease},heartbeat_at=clock_timestamp() where id=j.id returning * into j;
    return to_jsonb(j);
   end $function$`;
  await db.query(`create table agent_missions(id int primary key,project_id uuid);
   create table mission_assignments(id int primary key,mission_id int not null,role text not null,status text not null default 'queued',lease uuid,lease_until timestamptz,heartbeat_at timestamptz);
   create function public.project_usage_metered(p_project uuid) returns boolean language sql stable as $$ select p_project='00000000-0000-4000-8000-000000000001' $$`);
  // The reservation of a call, reduced to the statement that renews the lease.
  const reserve=lease=>`create or replace function public.try_reserve_mission_capacity(p_id uuid,p_lease uuid,p_call uuid,p_model text,p_tokens integer,p_routing boolean) returns boolean language plpgsql set search_path to 'public' as $function$
   begin
    update mission_assignments set heartbeat_at=now(),${lease} where lease=p_lease;return found;
   end $function$`;
  // Another statement than the released one stops the migration, and nothing is changed.
  const released=[claim("lease_until=clock_timestamp()+interval '6 minutes'"),reserve("lease_until=now()+interval '6 minutes'")];
  const source=async()=>(await db.query("select string_agg(pg_get_functiondef(oid),'' order by proname) d from pg_proc where proname in ('claim_mission_work_release_epoch','try_reserve_mission_capacity')")).rows[0].d;
  for(const [other,name] of [[claim("lease_until=clock_timestamp()+interval '7 minutes'"),/claim_mission_work_release_epoch/],
   [claim("lease_until=clock_timestamp()+interval '6 minutes'").replace('return to_jsonb(j);',"update mission_assignments set lease_until=clock_timestamp()+interval '6 minutes' where id=j.id;return to_jsonb(j);"),/claim_mission_work_release_epoch/],[reserve("lease_until=now()+interval '7 minutes'"),/try_reserve_mission_capacity/]]){
   for(const text of [...released,other])await db.query(text);
   const before=await source();await assert.rejects(db.query(sql),error=>/^Unexpected definition of/.test(error.message)&&name.test(error.message));await db.query('rollback');
   assert.equal(await source(),before);
  }
  for(const text of released)await db.query(text);
  await db.query(sql);const changed=await source();await db.query(sql);assert.equal(await source(),changed,'a second run changes nothing');
  const covered='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
  const cases=[[covered,'work',12],[covered,'plan',12],[covered,'compose',12],[covered,'review',12],[covered,'revise',12],[covered,'development',6],[other,'compose',6],[null,'work',6]];
  for(const [index,[project,role,minutes]] of cases.entries()){
   await db.query('insert into agent_missions values($1,$2)',[index,project]);await db.query('insert into mission_assignments(id,mission_id,role) values($1,$1,$2)',[index,role]);
   await db.query("select public.claim_mission_work_release_epoch('release',1,'deployment')");
   const left=async()=>Math.round((await db.query('select extract(epoch from lease_until-clock_timestamp())/60 m from mission_assignments where id=$1',[index])).rows[0].m);
   const call=()=>db.query("select public.try_reserve_mission_capacity(null,(select lease from mission_assignments where id=$1),null,'model',1,false)",[index]);
   assert.equal(await left(),minutes,[project,role].join(' '));
   await call();assert.equal(await left(),minutes,'a call does not make the lease shorter');
   // Late in its time the step still has six minutes from its newest call on, as before.
   await db.query("update mission_assignments set lease_until=clock_timestamp()+interval '2 minutes' where id=$1",[index]);await call();assert.equal(await left(),6);
  }
 }finally{
  if(db)await db.end().catch(()=>{});
  if(started)spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{timeout:30000});
  rmSync(dir,{recursive:true,force:true});
 }
});
