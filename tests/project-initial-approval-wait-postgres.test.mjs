import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('initial financial approval waits do not stall; exact genuine late grants recover once',{timeout:90000},async()=>{
 const versions=existsSync('/usr/lib/postgresql')?readdirSync('/usr/lib/postgresql').sort((a,b)=>Number(b)-Number(a)):[];
 const bin=process.env.KATIE_TEST_PG_BIN||versions.map(v=>join('/usr/lib/postgresql',v,'bin')).find(p=>existsSync(join(p,'initdb')));
 assert.ok(bin&&existsSync(join(bin,'initdb')),'Native PostgreSQL is required');
 const root=mkdtempSync(join(tmpdir(),'katie-initial-approval-')),data=join(root,'data'),log=join(root,'postgres.log');
 const clients=[];let started=false;
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  const tcp=process.env.KATIE_TEST_PG_TCP==='1',port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  const connect=async()=>{const c=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres'});await c.connect();clients.push(c);return c;};
  const db=await connect(),rival=await connect();
  const migration=name=>db.query(readFileSync('supabase/migrations/'+name,'utf8'));
  await db.query(readFileSync('tests/fixtures/project-base.sql','utf8'));
  for(const name of ['20261016211426_agent_management.sql','20261016234048_autonomous_missions.sql','20261017141136_chat_projects.sql',
   '20261018185909_project_phase_budgets.sql','20261019173216_developer_game_intake.sql','20261022093000_separate_project_resource_estimates.sql',
   '20261022160100_executive_developer_project_delegation.sql','20261026120000_project_completion_control.sql','20261028150650_project_paused_watchdog.sql',
   '202604030001_model_registry.sql'])await migration(name);
  await db.query(`create table benchmark_budget_accounts(id uuid primary key,developer_project_id uuid,developer_task_id uuid);
   create table benchmark_budget_calls(id uuid primary key,account_id uuid,legacy_mission_call_id uuid,reserved_tokens bigint,actual_tokens bigint,state text);
   create table benchmark_dollar_exposures(call_id uuid primary key,account_id uuid,exposure_microusd numeric);
   alter table actors add column actor_kind text;
   create table standalone_owner_bindings(owner_id uuid,actor_id uuid,chat_id uuid,revoked_at timestamptz);`);
  const ownerSql=readFileSync('supabase/migrations/20261029153000_standalone_deleted_scope_history.sql','utf8');
  const ownerStart=ownerSql.indexOf('create or replace function public.standalone_verify_scope');
  await db.query(ownerSql.slice(ownerStart,ownerSql.indexOf('$$;',ownerStart)+3));
  await migration('20261109172739_project_management_hierarchy.sql');
  const provider=readFileSync('supabase/migrations/20261110010000_provider_controlled_game_trial.sql','utf8');
  await db.query(provider.slice(provider.indexOf('create table public.project_provider_execution'),provider.indexOf('create table public.project_provider_dispatches')));
  await db.query(provider.match(/create function public\.project_provider_mode[\s\S]*?\$\$;/)[0]);
  await db.query(provider.slice(provider.indexOf('create table public.project_provider_requests'),provider.indexOf('create function public.project_provider_request_pending')));
  await migration('20261128195400_bind_project_owner_approval_terms.sql');
  const project=async(profile='software')=>{
   const id=randomUUID(),owner=randomUUID(),actor=randomUUID(),chat=randomUUID(),repo=randomUUID();
   await db.query('reset role');
   await db.query("insert into actors(id,name,actor_kind) values($1,'Fixture owner','standard')",[actor]);
   await db.query("insert into chats(id,actor_id,title) values($1,$2,'Existing approval workflow')",[chat,actor]);
   await db.query("insert into repo_sync_runs(id,repository_full_name) values($1,'fixture/application')",[repo]);
   await db.query('insert into standalone_owner_bindings values($1,$2,$3,null)',[owner,actor,chat]);
   await db.query(`select ${profile==='game'?'create_game_work_project':'create_work_project'}($1,$2,$3,$4,$5,$6)`,[id,'request-'+id,actor,chat,'Modify the saved application.',repo]);
   const p=(await db.query('select to_jsonb(p) value from work_projects p where id=$1',[id])).rows[0].value;
   const terms={objective:p.objective,clarifications:p.clarifications,repositoryId:p.repository_id,repository:p.repository_full_name,
    deadline:p.deadline,limits:{codingJobs:p.max_cycles,missions:p.max_missions,modelTokens:p.token_allowance}};
   return {id,owner,actor,chat,terms,hash:createHash('sha256').update(p.objective+p.clarifications).digest('hex')};
  };
  const waitDetail='Project financial authority is required before management inference';
  const wait=async(p,detail=waitDetail,age=false)=>{
   const lease=randomUUID();await db.query('reset role');
   await db.query("update work_projects set lease=$2,lease_until=now()+interval '5 minutes',progress_since=case when $3 then now()-interval '46 minutes' else progress_since end where id=$1",[p.id,lease,age]);
   await db.query('set role service_role');
   assert.equal((await db.query("select finish_work_project($1,$2,'wait',$3) ok",[p.id,lease,{detail}])).rows[0].ok,true);
   await db.query('reset role');
  };
  const authorize=async(p,c=db,autonomous=true)=>{await c.query('set role service_role');return c.query('select project_org_authorize($1,$2,$3,$4,$5,$6,$7) ok',[p.owner,p.id,p.hash,300000000,50000000,autonomous,p.terms]);};
  const row=async p=>{await db.query('reset role');return (await db.query('select * from work_projects where id=$1',[p.id])).rows[0];};
  const falseBlock=async()=>{const p=await project();await wait(p);await wait(p,waitDetail,true);assert.equal((await row(p)).status,'blocked');return p;};
  const approved=await falseBlock();await authorize(approved);await db.query('reset role');
  const late=await falseBlock(),unrelated=await falseBlock(),revoked=await falseBlock(),expired=await falseBlock(),changed=await falseBlock(),used=await falseBlock();
  const manual=await falseBlock(),changedRepo=await falseBlock(),intervening=await falseBlock();
  for(const p of [unrelated,revoked,expired,changed,used,changedRepo,intervening]){await authorize(p);await db.query('reset role');}
  await authorize(manual,db,false);await db.query('reset role');
  await db.query("update work_projects set detail='Unrelated execution failure' where id=$1",[unrelated.id]);
  await db.query('update standalone_owner_bindings set revoked_at=now() where owner_id=$1',[revoked.owner]);
  await db.query("update work_projects set deadline=now()-interval '1 second' where id=$1",[expired.id]);
  await db.query('update work_projects set max_missions=max_missions+1 where id=$1',[changed.id]);
  await db.query('update work_projects set repository_id=$2 where id=$1',[changedRepo.id,approved.terms.repositoryId]);
  await db.query("insert into project_events(project_id,event,data) values($1,'block',$2)",[intervening.id,{detail:'Later independent blocker'}]);
  // A real recorded mission, even completed/uncharged, is not an initial wait.
  const mid=randomUUID(),team=(await row(used)).team;
  await db.query('select create_mission($1,$2,$3,$4,$5)',[mid,'Recorded fixture work',team,20,null]);
  await db.query("update agent_missions set project_id=$2,project_kind='management',status='completed' where id=$1",[mid,used.id]);
  const original=await row(approved),authority=(await db.query('select * from project_organization_authority where project_id=$1',[approved.id])).rows[0];
  const pending=await project();await wait(pending);
  await db.query("update work_projects set progress_since=now()-interval '46 minutes' where id=$1",[pending.id]);

  await migration('20261129193000_initial_financial_approval_wait.sql');
  assert.equal((await row(approved)).status,'running','Previously saved genuine grant resumes without owner repetition');
  for(const p of [late,unrelated,revoked,expired,changed,used,manual,changedRepo,intervening])assert.equal((await row(p)).status,'blocked');
  assert.deepEqual((await db.query('select * from project_organization_authority where project_id=$1',[approved.id])).rows[0],authority);
  const resumed=await row(approved);
  for(const key of ['objective','clarifications','repository_id','repository_full_name','deadline','token_allowance','max_cycles','max_missions','cycles','spec','approval_hash','approved_hash','verified_sha','preview','completion_contract'])assert.deepEqual(resumed[key],original[key],key+' retained');
  assert.equal((await db.query('select count(*)::int n from agent_missions where project_id=$1',[approved.id])).rows[0].n,0);
  for(const role of ['anon','authenticated','service_role']){
   await db.query('set role '+role);await assert.rejects(db.query('select resume_initial_financial_approval_wait($1)',[late.id]),{code:'42501'});await db.query('reset role');
  }
  // Existing exact owner writer is atomic and idempotent under a racing replay.
  await Promise.all([authorize(late),authorize(late,rival)]);await db.query('reset role');
  assert.equal((await row(late)).status,'running');
  assert.equal((await db.query("select count(*)::int n from project_events where project_id=$1 and event='initial_financial_approval_wait_resumed'",[late.id])).rows[0].n,1);
  assert.equal((await db.query('select count(*)::int n from project_organization_authority where project_id=$1',[late.id])).rows[0].n,1);
  assert.equal((await db.query('select resume_initial_financial_approval_wait($1) ok',[late.id])).rows[0].ok,false);
  // A first approval can arrive before an old running wait is polled again.
  await authorize(pending);assert.equal((await row(pending)).progress_since,null);
  await wait(pending,'Delegated organization management is progressing.');
  const executionSince=(await row(pending)).progress_since;
  await authorize(pending);assert.deepEqual((await row(pending)).progress_since,executionSince,'Exact approval replay cannot reset the execution clock');

  for(const profile of ['software','game']){
   const p=await project(profile);await wait(p);await wait(p,waitDetail,true);
   assert.equal((await row(p)).status,'running');assert.equal((await row(p)).progress_since,null,'Approval wait is not execution progress');
   assert.equal((await db.query('select count(*)::int n from project_organization_authority where project_id=$1',[p.id])).rows[0].n,0);
   await authorize(p);await wait(p,'Delegated organization management is progressing.');
   assert.ok((await row(p)).progress_since,'Execution inactivity clock starts after approval');
   await wait(p,'Delegated organization management is progressing.',true);
   assert.equal((await row(p)).status,'blocked','Actual authorized inactivity still stops');
   assert.equal((await db.query('select resume_initial_financial_approval_wait($1) ok',[p.id])).rows[0].ok,false,'Recovery cannot excuse actual execution inactivity');
  }
 }finally{
  await Promise.all(clients.map(c=>c.end()));if(started)spawnSync(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{timeout:15000});rmSync(root,{recursive:true,force:true});
 }
});
