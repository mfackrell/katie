import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('optional mission receipts preserve original settlement and cannot roll it back',{timeout:90000},async()=>{
 const installed=existsSync('/usr/lib/postgresql')?readdirSync('/usr/lib/postgresql').sort((a,b)=>Number(b)-Number(a)):[];
 const bin=process.env.KATIE_TEST_PG_BIN||installed.map(v=>join('/usr/lib/postgresql',v,'bin')).find(p=>existsSync(join(p,'initdb')));
 assert.ok(bin&&existsSync(join(bin,'initdb')),'Native PostgreSQL required; set KATIE_TEST_PG_BIN');
 const root=mkdtempSync(join(tmpdir(),'katie-mission-receipts-')),data=join(root,'data'),log=join(root,'postgres.log');
 let started=false,db;
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  const tcp=process.env.KATIE_TEST_PG_TCP==='1',port=tcp?await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});}):55429;
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  await db.query(`create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
   create table repo_sync_runs(id uuid primary key);create table managed_agents(id uuid primary key);
   create table work_projects(id uuid primary key,status text,detail text,active_mission_id uuid);
   create table agent_tasks(id uuid primary key);
   create table model_registry(provider_name text,model_id text,pricing_status text,pricing_verified_at timestamptz,pricing_input_per_1m numeric,pricing_output_per_1m numeric,pricing_cached_input_per_1m numeric,primary key(provider_name,model_id));
   create table benchmark_budget_accounts(id uuid primary key,developer_project_id uuid,developer_task_id uuid);
   create table benchmark_budget_calls(id uuid primary key,account_id uuid,legacy_mission_call_id uuid,reserved_tokens bigint,actual_tokens bigint);
   create table benchmark_dollar_exposures(call_id uuid primary key,exposure_microusd numeric);
   create table project_organization_nodes(id uuid primary key,status text,decision_needed boolean,evidence jsonb);
   create table project_organization_exceptions(project_id uuid,origin_id uuid,owner_id uuid,reason text,detail text);`);
  const missions=readFileSync('supabase/migrations/20261016234048_autonomous_missions.sql','utf8');
  for(const name of ['agent_missions','mission_assignments','mission_calls'])await db.query(missions.match(new RegExp('create table public\\.'+name+' \\([\\s\\S]*?\\n\\);'))[0]);
  await db.query('alter table agent_missions add column project_id uuid;alter table mission_calls add column organization_exposure_microusd numeric,add column organization_unit_microusd numeric');
  const hierarchy=readFileSync('supabase/migrations/20261109172739_project_management_hierarchy.sql','utf8');
  await db.query(hierarchy.match(/create table project_organization_authority \([\s\S]*?\n\);/)[0]);
  await db.query(hierarchy.match(/create table project_organization_assignments \([\s\S]*?\n\);/)[0]);
  const provider=readFileSync('supabase/migrations/20261110010000_provider_controlled_game_trial.sql','utf8');
  for(const name of ['project_provider_execution','project_provider_dispatches','project_provider_requests'])await db.query(provider.match(new RegExp('create table public\\.'+name+' \\([\\s\\S]*?\\n\\);'))[0]);
  await db.query(readFileSync('supabase/migrations/20261017141136_chat_projects.sql','utf8').match(/create function public\.project_canonical\([\s\S]*?\$\$;/)[0]);
  await db.query(readFileSync('supabase/migrations/20261112235000_existing_organization_scope_ratification.sql','utf8').match(/create function public\.project_org_scope_ratification_execution_state\([\s\S]*?\$\$;/)[0]);
  await db.query('revoke all on function project_org_scope_ratification_execution_state(uuid) from public,anon,authenticated,service_role;grant execute on function project_org_scope_ratification_execution_state(uuid) to service_role');
  await db.query(hierarchy.match(/create function project_org_call_settlement\([\s\S]*?\$\$;/)[0]);
  await db.query('create trigger project_org_call_settle before update on mission_calls for each row execute function project_org_call_settlement()');
  const packages=readFileSync('supabase/migrations/20261109204356_director_work_packages.sql','utf8');
  for(const name of ['project_work_packages','project_work_package_attempts'])await db.query(packages.match(new RegExp('create table '+name+' \\([\\s\\S]*?\\n\\);'))[0]);
  await db.query(packages.match(/create function project_package_usage\([\s\S]*?\$\$;/)[0]);
  await db.query(packages.match(/create function project_package_settlement\([\s\S]*?\$\$;/)[0]);
  await db.query('create trigger project_package_settled_call after update on mission_calls for each row execute function project_package_settlement()');
  const original=missions.match(/create function public\.finish_mission_call\([\s\S]*?\$\$;/)[0];await db.query(original);
  await db.query('grant select,insert,update on agent_missions,mission_assignments,mission_calls to service_role;grant select on model_registry to service_role;revoke all on function finish_mission_call(uuid,integer) from public,anon,authenticated;grant execute on function finish_mission_call(uuid,integer) to service_role');
  const originalDefinition=(await db.query("select pg_get_functiondef('finish_mission_call(uuid,integer)'::regprocedure) body")).rows[0].body;
  const [project,mission,agent,job]=Array.from({length:4},()=>randomUUID());
  await db.query("insert into work_projects values($1,'running',null,$2)",[project,mission]);
  await db.query('insert into managed_agents values($1)',[agent]);
  await db.query("insert into agent_missions(id,objective,team,project_id) values($1,'Ordinary project analysis',$2,$3)",[mission,JSON.stringify([{id:agent}]),project]);
  await db.query("insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction) values($1,$2,'work','work',$3,'Complete analysis')",[job,mission,agent]);
  await db.query('insert into project_organization_authority values($1,$2,$3,1000000,100000,true,now())',[project,randomUUID(),'a'.repeat(64)]);
  await db.query("insert into model_registry values('openai','observed-model','verified',now(),2,8,1)");
  const admit=async(model='openai:observed-model')=>{const id=randomUUID();await db.query('insert into mission_calls(id,job_id,lease,model,reserved_tokens,organization_exposure_microusd,organization_unit_microusd) values($1,$2,$3,$4,100,800,8)',[id,job,randomUUID(),model]);await db.query('update agent_missions set calls=calls+1,reserved_tokens=reserved_tokens+100 where id=$1',[mission]);return id;};
  const receipt={provider:'openai',model:'observed-model',id:'response-1',operation:'execution',serviceTier:'default',responseStatus:'completed',usage:{input_tokens:20,output_tokens:10,total_tokens:30,input_tokens_details:{cached_tokens:5}}};
  const read=async id=>(await db.query('select * from mission_calls where id=$1',[id])).rows[0];
  const settle=async(id,tokens,metadata)=>{await db.query('select finish_mission_call($1,$2)',[id,tokens]);await db.query('select finish_mission_call($1,$2,$3)',[id,tokens,metadata]);};
  const old=await admit();await db.query('select finish_mission_call($1,30)',[old]);
  const executionHash=async()=>(await db.query('select project_org_scope_ratification_execution_state($1) hash',[project])).rows[0].hash;
  const executionFunction=async()=>(await db.query("select prosrc,proacl,prosecdef,proconfig,provolatile from pg_proc where oid='project_org_scope_ratification_execution_state(uuid)'::regprocedure")).rows[0];
  const beforeHash=await executionHash(),beforeFunction=await executionFunction(),beforeCall=await read(old);
  await db.query(readFileSync('supabase/migrations/20261128204800_ordinary_mission_provider_receipts.sql','utf8'));
  assert.equal((await db.query("select pg_get_functiondef('finish_mission_call(uuid,integer)'::regprocedure) body")).rows[0].body,originalDefinition);
  assert.equal(await executionHash(),beforeHash,'Nullable reporting column must preserve existing proposal/recovery execution hashes');
  const afterFunction=await executionFunction();
  assert.deepEqual({...afterFunction,prosrc:afterFunction.prosrc.replace("to_jsonb(c)-'provider_receipt'","to_jsonb(c)")},beforeFunction,'Only the reporting field projection changes; all original bindings and function security remain exact');
  assert.deepEqual(Object.fromEntries(Object.entries(await read(old)).filter(([key])=>key!=='provider_receipt')),beforeCall);
  await db.query('begin');
  try{
   await db.query('set local role service_role');await db.query('select finish_mission_call($1,30,$2)',[old,receipt]);
   assert.deepEqual((await read(old)).provider_receipt.receipt,receipt);
   assert.equal(await executionHash(),beforeHash,'Appending actual receipt metadata must preserve saved execution authority');
   await db.query('update mission_calls set reserved_tokens=reserved_tokens+1 where id=$1',[old]);
   assert.notEqual(await executionHash(),beforeHash,'Every original core call field remains execution-bound');
  }finally{await db.query('rollback');}
  for(const role of ['anon','authenticated']){await db.query('set role '+role);await assert.rejects(db.query('select finish_mission_call($1,30,$2)',[randomUUID(),receipt]),{code:'42501'});await db.query('reset role');}
  await db.query('set role service_role');
  assert.equal((await read(old)).provider_receipt,null);
  const id=await admit();await db.query('select finish_mission_call($1,30,$2)',[id,receipt]);
  assert.equal((await read(id)).status,'reserved','Optional overload cannot perform canonical settlement');
  assert.equal((await read(id)).provider_receipt,null);await settle(id,30,receipt);
  const saved=await read(id);assert.equal(saved.status,'completed');assert.equal(saved.actual_tokens,30);assert.equal(Number(saved.organization_exposure_microusd),800,'Existing conservative exposure is unchanged');
  assert.deepEqual(saved.provider_receipt.receipt,receipt);assert.equal(saved.provider_receipt.pricingSnapshot.inputPerMillion,2);
  assert.equal(saved.provider_receipt.pricingSnapshot.cachedInputPerMillion,1);assert.match(saved.provider_receipt.costBasis,/no calculated or invoiced cost/);
  assert.equal((await db.query('select actual_tokens from agent_missions')).rows[0].actual_tokens,60);
  await db.query('reset role');await db.query('update model_registry set pricing_input_per_1m=9');await db.query('set role service_role');
  await db.query('select finish_mission_call($1,30,$2)',[id,receipt]);await db.query('select finish_mission_call($1,30,$2)',[id,{...receipt,id:'different-response'}]);
  assert.deepEqual((await read(id)).provider_receipt,saved.provider_receipt);assert.equal((await db.query('select actual_tokens from agent_missions')).rows[0].actual_tokens,60);
  for(const invalid of [null,{}, {...receipt,operation:undefined},{...receipt,model:'wrong-model'},{...receipt,usage:{total_tokens:999}},{...receipt,usage:'invalid'},{...receipt,nativeUsage:'x'.repeat(40000)}]){
   const call=await admit();await settle(call,30,invalid);
   const row=await read(call);assert.equal(row.status,'completed');assert.equal(row.actual_tokens,30);assert.equal(row.provider_receipt,null);
  }
  // Missing pricing cannot erase usage or invent a dollar amount.
  const unpriced=await admit('anthropic:unpriced-model'),raw={input_tokens:10,output_tokens:5,cache_read_input_tokens:10,cache_creation_input_tokens:5};
  const native={provider:'anthropic',model:'unpriced-model',operation:'routing',id:'msg-observed',nativeUsage:raw,usage:{input_tokens:25,output_tokens:5,total_tokens:30}};
  await settle(unpriced,30,native);
  const unpricedReceipt=(await read(unpriced)).provider_receipt;assert.deepEqual(unpricedReceipt.receipt.nativeUsage,raw);assert.equal(unpricedReceipt.pricingSnapshot,null);
  const uncertain=await admit();await settle(uncertain,null,{provider:'openai',model:'observed-model',operation:'execution',id:'response-usage-missing'});
  assert.equal((await read(uncertain)).status,'uncertain');assert.equal((await read(uncertain)).actual_tokens,null);assert.equal(Number((await read(uncertain)).organization_exposure_microusd),800);
  // Metadata must not re-run financial/package gates if the world changed
  // after settlement. Real accounting changes must still run both guards.
  await db.query('reset role');await db.query('begin');
  const manager=randomUUID(),worker=randomUUID(),packageId=randomUUID();
  await db.query("insert into project_organization_nodes values($1,'accepted',false,'{\"accepted\":true}'),($2,'accepted',false,'{}')",[manager,worker]);
  await db.query(`insert into project_work_packages(id,project_id,manager_id,worker_id,writer_id,reviewer_id,milestone_index,scope_hash,contract,contract_hash,paths,token_limit,ceiling_microusd,deadline,max_attempts,status,evidence,commissioned_by)
   values($1,$2,$3,$4,$4,$3,0,'scope','{}','contract','{}',100000,1,now()+interval '1 hour',1,'accepted','{"accepted":true}',$5)`,[packageId,project,manager,worker,job]);
  await db.query('insert into project_work_package_attempts values($1,1,$2,$3)',[packageId,mission,'a'.repeat(40)]);
  await db.query('update project_organization_authority set ceiling_microusd=1,per_call_microusd=1');
  await db.query('set local role service_role');await db.query('select finish_mission_call($1,30,$2)',[old,receipt]);await db.query('reset role');
  assert.equal((await db.query('select status from work_projects')).rows[0].status,'running');
  assert.deepEqual((await db.query('select status,evidence from project_work_packages')).rows[0],{status:'accepted',evidence:{accepted:true}});
  assert.equal((await db.query('select decision_needed from project_organization_nodes where id=$1',[manager])).rows[0].decision_needed,false);
  assert.equal((await db.query('select count(*)::int n from project_organization_exceptions')).rows[0].n,0);
  await db.query("update mission_calls set actual_tokens=31,provider_receipt=jsonb_set(provider_receipt,'{receipt,id}','\"updated-with-real-usage\"') where id=$1",[old]);
  assert.equal((await db.query('select status from work_projects')).rows[0].status,'blocked');
  assert.equal((await db.query('select status from project_work_packages')).rows[0].status,'review');
  assert.equal((await db.query('select count(*)::int n from project_organization_exceptions')).rows[0].n,1);
  await db.query('rollback');
  // Exercise an actual database reporting failure after primary settlement.
  await db.query('reset role');await db.query("create function deny_fixture_receipt() returns trigger language plpgsql as $$begin if new.provider_receipt is distinct from old.provider_receipt then raise exception 'fixture reporting unavailable';end if;return new;end$$;create trigger deny_fixture_receipt before update on mission_calls for each row execute function deny_fixture_receipt()");
  await db.query('set role service_role');const blockedTelemetry=await admit();await settle(blockedTelemetry,30,receipt);
  assert.equal((await read(blockedTelemetry)).status,'completed');assert.equal((await read(blockedTelemetry)).actual_tokens,30);assert.equal((await read(blockedTelemetry)).provider_receipt,null);
  const invalidSettlement=await admit();await assert.rejects(settle(invalidSettlement,-1,receipt),/Invalid usage/);
  assert.equal((await read(invalidSettlement)).status,'reserved','Primary settlement failures retain existing semantics');
  await db.query('reset role');assert.equal((await db.query('select status from work_projects')).rows[0].status,'running');
 }finally{
  await db?.end();if(started)spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{timeout:15000});rmSync(root,{recursive:true,force:true});
 }
});
