import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('project changes atomically retain original software context and require fresh authority',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 const root=mkdtempSync(join(tmpdir(),'katie-project-followup-')),data=join(root,'data'),log=join(root,'postgres.log');
 const clients=[];let started=false;
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  const tcp=process.env.KATIE_TEST_PG_TCP==='1';
  const port=Number(process.env.KATIE_TEST_PG_PORT)||await new Promise((resolve,reject)=>{const server=createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(error=>error?reject(error):resolve(port));});});
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  const connect=async()=>{const client=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres'});await client.connect();clients.push(client);return client;};
  const db=await connect(),rival=await connect();
  const migration=name=>db.query(readFileSync('supabase/migrations/'+name,'utf8'));
  await db.query(readFileSync('tests/fixtures/project-base.sql','utf8'));
  for(const name of ['20261016211426_agent_management.sql','20261016234048_autonomous_missions.sql','20261017141136_chat_projects.sql',
   '20261018185909_project_phase_budgets.sql','20261019173216_developer_game_intake.sql','20261022093000_separate_project_resource_estimates.sql',
   '20261022160100_executive_developer_project_delegation.sql','20261026120000_project_completion_control.sql'])await migration(name);
  const actor=randomUUID(),repo=randomUUID();
  await db.query("insert into actors(id,name) values($1,'Follow-up fixture owner')",[actor]);
  await db.query("insert into repo_sync_runs(id,repository_full_name) values($1,'fixture/existing-software')",[repo]);
  const makeSource=async({status='stopped',profile='software',objective='Maintain the existing inventory application',clarifications='Preserve saved records and keyboard access.',chatId}={})=>{
   const id=randomUUID(),chat=chatId??randomUUID();
   await db.query('reset role');if(!chatId)await db.query("insert into chats(id,actor_id,title) values($1,$2,'Existing software')",[chat,actor]);
   await db.query('set role service_role');
   await db.query(`select ${profile==='game'?'create_game_work_project':'create_work_project'}($1,$2,$3,$4,$5,$6)`,[id,'source-'+id,actor,chat,objective,repo]);
   await db.query('reset role');
   const finalContract={path:'/inventory',scenarios:[{name:'Existing records',steps:[{action:'expectText',selector:'#stock',value:'12'}]}]};
   const contractHash=(await db.query("select encode(sha256(convert_to(project_canonical($1::jsonb),'UTF8')),'hex') hash",[finalContract])).rows[0].hash;
   await db.query("update work_projects set status=$2,clarifications=$3,repository_full_name='fixture/existing-software',spec=$4,approval_hash=$5,approved_hash=$5,baseline_sha=$6,verified_sha=$7,preview=$8,result='Saved original result',cycles=2 where id=$1",
    [id,status,clarifications,{requirements:['Preserve original records'],allowedPaths:['app/inventory/'],milestones:[],finalContract},'a'.repeat(64),'b'.repeat(40),'c'.repeat(40),{immutable:true,headSha:'c'.repeat(40),url:'https://fixture.example/inventory',deploymentId:1,statusId:2,browserAcceptance:{version:1,projectId:id,passed:true,headSha:'c'.repeat(40),deploymentId:1,statusId:2,url:'https://fixture.example/inventory',contractHash,checks:[{name:'Existing records',passed:true}]}}]);
   return {id,chat};
  };
  // Existing completed projects predate organization enforcement. Their
  // acceptance is historical input; this test never fabricates new acceptance.
  const completed=await makeSource({status:'completed'}),game=await makeSource({status:'completed',profile:'game',objective:'Maintain the existing browser game'});
  const proofSource=await makeSource({status:'completed'});
  const blocked=await makeSource({status:'blocked'}),blockedRace=await makeSource({status:'blocked'});
  await db.query("update work_projects set phase='browser_check',preview=null where id=any($1::uuid[])",[[blocked.id,blockedRace.id]]);
  // Actual native mission/task history predates organization adoption, as do
  // these source projects. No execution/admission triggers are disabled.
  const blockedMission=randomUUID();
  const sourceTeam=(await db.query('select team from work_projects where id=$1',[blocked.id])).rows[0].team;
  await db.query('select create_mission($1,$2,$3,$4,$5)',[blockedMission,'Retained original implementation',[sourceTeam[2]],20,repo]);
  await db.query("update agent_missions set project_id=$2,project_kind='development',status='blocked' where id=$1",[blockedMission,blocked.id]);
  await db.query("update mission_assignments set status='stopped',role='development',job_key='development' where mission_id=$1",[blockedMission]);
  const blockedJob=(await db.query('select id from mission_assignments where mission_id=$1',[blockedMission])).rows[0].id;
  await db.query("insert into mission_assignments(mission_id,job_key,role,agent_id,instruction) values($1,'compose','compose',$2,'Historical unused composition'),($1,'review','review',$2,'Historical unused review')",[blockedMission,sourceTeam[2]]);
  const taskChat=randomUUID(),developer=(await db.query('select * from managed_agents where id=$1',[sourceTeam[2]])).rows[0];
  await db.query("insert into chats(id,actor_id,title) values($1,$2,'Original managed task')",[taskChat,developer.actor_id]);
  await db.query("insert into agent_tasks(id,agent_id,actor_id,chat_id,snapshot,definition_version,kind,initial_input,input,repository_id,request_id,status) values($1,$2,$3,$4,$5,$6,'development','Original implementation','Original implementation',$7,$8,'blocked')",[blockedJob,developer.id,developer.actor_id,taskChat,developer.config,developer.version,repo,'task-'+blockedJob]);
  const earlierBlocked=await makeSource(),latestTerminal=await makeSource({chatId:earlierBlocked.chat}),earlierMission=randomUUID();
  await db.query("update work_projects set status='blocked',phase='assessment',preview=null where id=$1",[earlierBlocked.id]);
  await db.query('select create_mission($1,$2,$3,$4,$5)',[earlierMission,'Earlier retained implementation',[sourceTeam[2]],20,repo]);
  await db.query("update agent_missions set project_id=$2,project_kind='development',status='blocked' where id=$1",[earlierMission,earlierBlocked.id]);
  await db.query("update mission_assignments set status='stopped' where mission_id=$1",[earlierMission]);
  const older=await makeSource({chatId:completed.chat});
  await db.query("update work_projects set created_at=(select created_at-interval '1 day' from work_projects where id=$2) where id=$1",[older.id,completed.id]);
  await migration('202604030001_model_registry.sql');
  await db.query(`create table benchmark_budget_accounts(id uuid primary key,developer_project_id uuid,developer_task_id uuid);
   create table benchmark_budget_calls(id uuid primary key,account_id uuid,legacy_mission_call_id uuid,reserved_tokens bigint,actual_tokens bigint,state text);
   create table benchmark_dollar_exposures(call_id uuid primary key,account_id uuid,exposure_microusd numeric);
   alter table actors add column actor_kind text;
   create table standalone_owner_bindings(owner_id uuid,actor_id uuid,chat_id uuid,revoked_at timestamptz);`);
  const ownerSql=readFileSync('supabase/migrations/20261029153000_standalone_deleted_scope_history.sql','utf8');
  const ownerStart=ownerSql.indexOf('create or replace function public.standalone_verify_scope');
  await db.query(ownerSql.slice(ownerStart,ownerSql.indexOf('$$;',ownerStart)+3));
  await migration('20261109172739_project_management_hierarchy.sql');
  await migration('20261109192013_functional_director_reporting.sql');
  // Use the real provider registry/request DDL; no provider requests are made.
  const providerSql=readFileSync('supabase/migrations/20261110010000_provider_controlled_game_trial.sql','utf8');
  await db.query(providerSql.slice(providerSql.indexOf('create table public.project_provider_execution'),providerSql.indexOf('create table public.project_provider_dispatches')));
  await db.query(providerSql.slice(providerSql.indexOf('create table public.project_provider_requests'),providerSql.indexOf('create function public.project_provider_request_pending')));
  await migration('20261129000000_project_followup_context.sql');
  assert.deepEqual((await db.query("select proname,prosecdef from pg_proc where oid in ('create_work_project(uuid,text,uuid,uuid,text,uuid)'::regprocedure,'create_game_work_project(uuid,text,uuid,uuid,text,uuid)'::regprocedure,'project_followup_insert_guard()'::regprocedure) order by proname")).rows.map(row=>row.prosecdef),[false,false,false]);
  await db.query('insert into project_organization_authority values($1,$2,$3,7000000,500000,true,now())',[completed.id,randomUUID(),'a'.repeat(64)]);
  const snapshot=async source=>({
   project:(await db.query('select to_jsonb(p) v from work_projects p where id=$1',[source])).rows[0].v,
   events:(await db.query('select to_jsonb(e) v from project_events e where project_id=$1 order by id',[source])).rows,
   authority:(await db.query('select to_jsonb(a) v from project_organization_authority a where project_id=$1',[source])).rows,
   nodes:(await db.query('select to_jsonb(n) v from project_organization_nodes n where project_id=$1 order by id',[source])).rows,
  });
  const before=await snapshot(completed.id),child=randomUUID(),request='change-'+child,text='Add a saved filter without changing existing records.';
  const args=[completed.id,child,request,actor,completed.chat,text];
  const call=(client,values=args)=>client.query('select create_project_followup($1,$2,$3,$4,$5,$6) p',values);
  for(const role of ['anon','authenticated']){
   await db.query('set role '+role);await assert.rejects(call(db),{code:'42501'});
   await assert.rejects(db.query('select project_followup_source($1)',[completed.id]),{code:'42501'});
  }
  await db.query('set role service_role');
  await assert.rejects(call(db,[...args.slice(0,5),'x'.repeat(7990)]),/exceed 8000/);
  await assert.rejects(call(db,[...args.slice(0,3),randomUUID(),completed.chat,text]),/context required|terminal project/);
  await assert.rejects(call(db,[...args.slice(0,4),game.chat,text]),/terminal project/);
  await rival.query('set role service_role');
  const race=await Promise.all([call(db),call(rival)]);
  assert.deepEqual(race[0].rows[0].p,race[1].rows[0].p,'Concurrent exact replay returns the same project');
  const created=race[0].rows[0].p;
  assert.equal(created.id,child);assert.equal(created.organization_version,1);assert.equal(created.profile,'software');
  assert.equal(created.repository_id,repo);assert.equal(created.cycles,0);assert.equal(created.clarifications,'');
  assert.ok(created.objective.includes(before.project.objective));assert.ok(created.objective.includes(before.project.clarifications));assert.ok(created.objective.endsWith(text));
  for(const key of ['spec','approval_hash','approved_hash','verified_sha','baseline_sha','preview','active_mission_id'])assert.equal(created[key],null,key+' must not be inherited');
  assert.equal(created.completion_contract.scopeHash,null);
  assert.deepEqual(await snapshot(completed.id),before,'Original project, history, authority and organization remain exact');
  assert.equal((await db.query('select count(*)::int n from project_organization_authority where project_id=$1',[child])).rows[0].n,0);
  assert.equal((await db.query("select count(*)::int n from project_events where project_id=$1 and event='project_change_requested'",[child])).rows[0].n,1);
  const context=(await db.query('select project_followup_source($1) s',[child])).rows[0].s;
  assert.equal(context.sourceProjectId,completed.id);assert.equal(context.verifiedSource,true);assert.equal(context.acceptedOriginal,true);assert.equal(context.requestedChange,text);
  assert.deepEqual(context.source.spec,before.project.spec);assert.deepEqual(context.source.preview,before.project.preview);
  assert.equal(context.source.verifiedSha,before.project.verified_sha);assert.equal(context.source.approvedScopeHash,before.project.approved_hash);
  assert.equal((await db.query('select project_followup_source($1) s',[completed.id])).rows[0].s,null);
  for(const changed of [[completed.id,child,request,actor,completed.chat,'Another change'],[completed.id,randomUUID(),request,actor,completed.chat,text],[completed.id,child,'other-request',actor,completed.chat,text],[older.id,child,request,actor,completed.chat,text]])await assert.rejects(call(db,changed),/identity conflict/);
  await assert.rejects(call(db,[completed.id,randomUUID(),'stale-source',actor,completed.chat,text]),/no longer the latest/);
  const lease=randomUUID();await db.query("update work_projects set lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[child,lease]);
  const waiting=(await db.query('select project_org_schedule($1,$2) s',[child,lease])).rows[0].s;
  assert.equal(waiting.waiting,true);assert.match(waiting.detail,/financial authority/);
  assert.equal((await db.query('select count(*)::int n from agent_missions where project_id=$1',[child])).rows[0].n,0,'No paid mission is dispatched by follow-up creation');
  await assert.rejects(db.query("insert into project_events(project_id,event,data) values($1,'project_change_requested','{}')",[child]),/authenticated creation RPC/);
  await db.query('reset role');
  await assert.rejects(db.query("update project_events set data='{}' where project_id=$1 and event='project_change_requested'",[child]),/immutable/);
  await assert.rejects(db.query("update project_events set event='project_change_requested' where project_id=$1 and event='created'",[child]),/immutable/);
  await assert.rejects(db.query("delete from project_events where project_id=$1 and event='project_change_requested'",[child]),/immutable/);
  await db.query('begin');
  try{
   await db.query("update work_projects set detail='Unrelated progress note',updated_at=clock_timestamp() where id=$1",[completed.id]);
   await db.query('set local role service_role');assert.deepEqual((await db.query('select project_followup_source($1) s',[child])).rows[0].s,context,'Unrelated source notes do not invalidate the saved source');
  }finally{await db.query('rollback');}
  await db.query('begin');
  try{
   await db.query("update work_projects set verified_sha=$2 where id=$1",[completed.id,'d'.repeat(40)]);
   await db.query('set local role service_role');await assert.rejects(db.query('select project_followup_source($1)',[child]),/no longer matches/);
  }finally{await db.query('rollback');}
  await db.query('begin');
  try{
   await db.query('update work_projects set repository_id=null where id=$1',[child]);
   await db.query('set local role service_role');await assert.rejects(db.query('select project_followup_source($1)',[child]),/no longer matches/);
  }finally{await db.query('rollback');}
  for(const status of ['stopped','failed']){
   const source=await makeSource({status});const id=randomUUID();await db.query('set role service_role');
   const next=(await call(db,[source.id,id,'change-'+id,actor,source.chat,'Keep the saved implementation and add a clear empty state.'])).rows[0].p;
   assert.equal(next.organization_version,1);const partial=(await db.query('select project_followup_source($1) s',[id])).rows[0].s;
   assert.equal(partial.acceptedOriginal,false);assert.equal(partial.verifiedSource,true);assert.equal(partial.source.verifiedSha,'c'.repeat(40),'Verified partial source is retained without claiming completed delivery');
  }
  for(const [path,value] of [[['immutable'],false],[['headSha'],'d'.repeat(40)],[['browserAcceptance','projectId'],randomUUID()],
   [['browserAcceptance','headSha'],'d'.repeat(40)],[['browserAcceptance','deploymentId'],99],[['browserAcceptance','statusId'],99],
   [['browserAcceptance','url'],'https://unrelated.example/'],[['browserAcceptance','contractHash'],'f'.repeat(64)],
   [['browserAcceptance','passed'],'true'],[['browserAcceptance','checks','0','passed'],false],[['browserAcceptance','checks','0','name'],'Different scenario']]){
   await db.query('begin');
   try{
    await db.query('reset role');await db.query('update work_projects set preview=jsonb_set(preview,$2::text[],$3::jsonb) where id=$1',[proofSource.id,path,JSON.stringify(value)]);
    const id=randomUUID();await db.query('set local role service_role');
    await call(db,[proofSource.id,id,'proof-'+id,actor,proofSource.chat,'Add a saved filter.']);
    const evidence=(await db.query('select project_followup_source($1) s',[id])).rows[0].s;
    assert.equal(evidence.source.status,'completed');assert.equal(evidence.verifiedSource,false,path.join('.'));assert.equal(evidence.acceptedOriginal,false,'Completed status alone cannot claim accepted delivery');
    assert.equal(evidence.source.verifiedSha,'c'.repeat(40),'Original recorded native increment remains available');
   }finally{await db.query('rollback');}
  }
  const unverified=await makeSource();await db.query('reset role');
  await db.query('update work_projects set verified_sha=null,preview=null where id=$1',[unverified.id]);
  const unverifiedChild=randomUUID();await db.query('set role service_role');
  await call(db,[unverified.id,unverifiedChild,'unverified-'+unverifiedChild,actor,unverified.chat,'Finish the original screen.']);
  const unverifiedContext=(await db.query('select project_followup_source($1) s',[unverifiedChild])).rows[0].s;
  assert.equal(unverifiedContext.acceptedOriginal,false);assert.equal(unverifiedContext.verifiedSource,false);assert.equal(unverifiedContext.source.verifiedSha,null);assert.equal(unverifiedContext.source.preview,null);
  assert.equal(unverifiedContext.source.baselineSha,'b'.repeat(40),'Unverified baseline remains explicitly separate from verified source');
  await db.query('set role service_role');
  const gameChild=randomUUID();const nextGame=(await call(db,[game.id,gameChild,'game-change-'+gameChild,actor,game.chat,'Add keyboard shortcuts.'])).rows[0].p;
  assert.equal(nextGame.profile,'game');assert.equal((await db.query('select game_project_specialist_valid($1) ok',[gameChild])).rows[0].ok,true);
  const raceSource=await makeSource();await db.query('set role service_role');
  const different=await Promise.allSettled([db,rival].map(client=>{const id=randomUUID();return call(client,[raceSource.id,id,'race-'+id,actor,raceSource.chat,'Add an export option.']);}));
  assert.equal(different.filter(r=>r.status==='fulfilled').length,1,'Only one different request can consume the latest source');
  assert.match(different.find(r=>r.status==='rejected').reason.message,/no longer the latest/);
  const active=await makeSource({status:'running'});await db.query('set role service_role');
  await assert.rejects(call(db,[active.id,randomUUID(),'active-change',actor,active.chat,'Add export.']),/terminal project/);
  await db.query('reset role');

  const blockedBefore=await snapshot(blocked.id);
  // A selected terminal source cannot hide a different excluded blocked row
  // whose child work is still active. Once drained, both histories stay exact.
  const earlierBefore=await snapshot(earlierBlocked.id),latestBefore=await snapshot(latestTerminal.id),latestChild=randomUUID();
  const latestArgs=[latestTerminal.id,latestChild,'latest-'+latestChild,actor,latestTerminal.chat,'Improve the retained layout.'];
  for(const sql of ["update mission_assignments set lease=gen_random_uuid() where mission_id=$1","update agent_missions set status='running' where id=$1"]){
   await db.query('begin');
   try{
    await db.query(sql,[earlierMission]);await db.query('set local role service_role');
    await assert.rejects(call(db,latestArgs),/earlier project.*active work/);
   }finally{await db.query('rollback');}
  }
  await db.query('set role service_role');await call(db,latestArgs);await db.query('reset role');
  assert.deepEqual(await snapshot(earlierBlocked.id),earlierBefore);assert.deepEqual(await snapshot(latestTerminal.id),latestBefore);
  const missionHistory=async()=>(await db.query('select to_jsonb(m) mission,to_jsonb(j) job,to_jsonb(t) task from agent_missions m join mission_assignments j on j.mission_id=m.id left join agent_tasks t on t.id=j.id where m.id=$1 order by j.id',[blockedMission])).rows;
  const blockedHistory=await missionHistory();
  assert.equal(blockedHistory.filter(row=>row.job.status==='queued').length,2,'Historical queued placeholders remain present under a blocked mission');
  const blockedArgs=()=>{const id=randomUUID();return [blocked.id,id,'blocked-change-'+id,actor,blocked.chat,'Improve the rejected layout while preserving behavior.'];};
  const rejectedMutation=async(sql,params=[])=>{
   await db.query('begin');
   try{
    await db.query('reset role');await db.query(sql,params);await db.query('set local role service_role');
    await assert.rejects(call(db,blockedArgs()),/drained blocked final-stage/);
   }finally{await db.query('rollback');}
  };
  for(const [column,value] of [['phase','development'],['verified_sha',null],['verified_sha','invalid'],['approved_hash',null],['approval_hash','d'.repeat(64)],['repository_id',null],['active_mission_id',blockedMission],['lease',randomUUID()],['lease_until',new Date().toISOString()]]){
   await rejectedMutation(`update work_projects set ${column}=$2 where id=$1`,[blocked.id,value]);
  }
  await rejectedMutation('update work_projects set approved_hash=null,spec=null where id=$1',[blocked.id]);
  for(const status of ['draft','running','awaiting_approval'])await rejectedMutation('update agent_missions set status=$2 where id=$1',[blockedMission,status]);
  for(const status of ['running','waiting_external','awaiting_approval'])await rejectedMutation('update mission_assignments set status=$2 where id=$1',[blockedJob,status]);
  for(const column of ['lease','lease_until'])await rejectedMutation(`update mission_assignments set ${column}=$2 where id=$1`,[blockedJob,column==='lease'?randomUUID():new Date().toISOString()]);
  for(const status of ['running','pending','dispatching','submitted'])await rejectedMutation('update agent_tasks set status=$2 where id=$1',[blockedJob,status]);
  await rejectedMutation("insert into mission_calls(id,job_id,lease,model,reserved_tokens,status) values($1,$2,$3,'fixture/provider',10,'reserved')",[randomUUID(),blockedJob,randomUUID()]);
  await db.query('reset role');
  await db.query("insert into project_provider_execution(project_id,owner_id,objective_hash,deadline) values($1,$2,$3,now()+interval '1 hour')",[blocked.id,randomUUID(),'a'.repeat(64)]);
  await rejectedMutation("insert into project_provider_requests(id,project_id,mission_id,assignment_id,worker_id,execution_attempt,operation,request_hash) values($1,$2,$3,$4,$5,'original-attempt','inference',$6)",[randomUUID(),blocked.id,blockedMission,blockedJob,developer.id,'e'.repeat(64)]);
  const ordinaryArgs=()=>{const id=randomUUID();return [id,'ordinary-'+id,actor,blocked.chat,'Unbound replacement',repo];};
  await db.query('set role service_role');
  for(const fn of ['create_work_project','create_game_work_project'])await assert.rejects(db.query(`select ${fn}($1,$2,$3,$4,$5,$6)`,ordinaryArgs()),/authenticated follow-up/);
  await assert.rejects(db.query("insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team) select $1,$2,actor_id,chat_id,'Unbound replacement',repository_id,team from work_projects where id=$3",[randomUUID(),'direct-unbound',blocked.id]),/authenticated follow-up/);
  // Terminal history may still be inserted, but cannot be used to bypass the
  // guarded creation path by activating or moving it afterward.
  await db.query('begin');
  try{
   const historical=randomUUID();
   await db.query("insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team,status) select $1,$2,actor_id,chat_id,'Historical source',repository_id,team,'stopped' from work_projects where id=$3",[historical,'historical-'+historical,blocked.id]);
   await assert.rejects(db.query("update work_projects set status='running' where id=$1",[historical]),/authenticated follow-up/);
  }finally{await db.query('rollback');}
  await db.query('begin');
  try{await assert.rejects(db.query('update work_projects set chat_id=$2 where id=$1',[active.id,blocked.chat]),/authenticated follow-up/);}finally{await db.query('rollback');}
  await db.query('reset role');
  // A NULL proof must retain index membership even for privileged SQL. This
  // catches three-valued predicate mistakes independently of the RPC guard.
  await db.query('begin');
  try{
   await db.query('update work_projects set verified_sha=null where id=$1',[blocked.id]);
   await assert.rejects(db.query("insert into work_projects(id,request_id,actor_id,chat_id,objective,repository_id,team) select $1,$2,actor_id,chat_id,'Invalid source replacement',repository_id,team from work_projects where id=$3",[randomUUID(),'missing-proof',blocked.id]),{code:'23505'});
  }finally{await db.query('rollback');}
  const blockedChange=blockedArgs();await db.query('set role service_role');
  const blockedReplay=await Promise.all([call(db,blockedChange),call(rival,blockedChange)]);
  assert.deepEqual(blockedReplay[0].rows,blockedReplay[1].rows);
  const blockedContext=(await db.query('select project_followup_source($1) s',[blockedChange[1]])).rows[0].s;
  assert.equal(blockedContext.source.status,'blocked');assert.equal(blockedContext.source.phase,'browser_check');assert.equal(blockedContext.source.activeMissionId,null);
  assert.equal(blockedContext.acceptedOriginal,false);assert.equal(blockedContext.verifiedSource,false);assert.equal(blockedContext.source.verifiedSha,'c'.repeat(40));
  assert.equal(blockedReplay[0].rows[0].p.approved_hash,null);assert.equal(blockedReplay[0].rows[0].p.spec,null);
  assert.equal((await db.query('select count(*)::int n from project_organization_authority where project_id=$1',[blockedChange[1]])).rows[0].n,0);
  await assert.rejects(db.query("select control_work_project($1,$2,$3,'resume')",[blocked.id,actor,blocked.chat]),{code:'23505'});
  await db.query('reset role');
  for(const phase of ['assessment','delivery']){
   await db.query('begin');
   try{
    await db.query('update work_projects set phase=$2 where id=$1',[blocked.id,phase]);
    await db.query('set local role service_role');await assert.rejects(db.query('select project_followup_source($1)',[blockedChange[1]]),/no longer matches/);
   }finally{await db.query('rollback');}
  }
  await db.query('begin');
  try{
   await db.query("update agent_tasks set status='submitted' where id=$1",[blockedJob]);
   await db.query('set local role service_role');await assert.rejects(db.query('select project_followup_source($1)',[blockedChange[1]]),/no longer matches/);
  }finally{await db.query('rollback');}
  assert.deepEqual(await snapshot(blocked.id),blockedBefore,'Blocked original and its history/authority remain unchanged');
  assert.deepEqual(await missionHistory(),blockedHistory);
  await db.query('set role service_role');
  const blockedRaceResult=await Promise.allSettled([db,rival].map(client=>{const id=randomUUID();return call(client,[blockedRace.id,id,'blocked-race-'+id,actor,blockedRace.chat,'Revise the rejected layout.']);}));
  assert.equal(blockedRaceResult.filter(r=>r.status==='fulfilled').length,1);assert.match(blockedRaceResult.find(r=>r.status==='rejected').reason.message,/no longer the latest/);
  await db.query('reset role');
  const atomic=await makeSource();await db.query('reset role');
  const counts=async()=>(await db.query('select (select count(*) from work_projects)::int projects,(select count(*) from managed_agents)::int agents,(select count(*) from project_events)::int events')).rows[0];
  const priorCounts=await counts();
  await db.query("create function reject_followup_fixture() returns trigger language plpgsql as $$begin if new.event='project_change_requested' then raise exception 'fixture event persistence failed';end if;return new;end$$;create trigger reject_followup_fixture before insert on project_events for each row execute function reject_followup_fixture()");
  await db.query('set role service_role');await assert.rejects(call(db,[atomic.id,randomUUID(),'atomic-change',actor,atomic.chat,'Add export.']),/fixture event persistence failed/);
  await db.query('reset role');assert.deepEqual(await counts(),priorCounts,'Source event failure rolls back the child, new director, and history atomically');
  assert.deepEqual(await snapshot(completed.id),before);
 }finally{
  for(const client of clients)await client.end();
  if(started)spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{timeout:15000});
  rmSync(root,{recursive:true,force:true});
 }
});
