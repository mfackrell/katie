import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('current ordinary WIP owner proposal waits without purchasing management or changing its snapshot',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL binaries are required');
 const root=mkdtempSync(join(tmpdir(),'katie-owner-proposal-wait-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let started=false,db;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  // Exercise the exact production outer scheduler and new read-only predicate.
  // Unrelated package paths are absent; the existing lower scheduling boundary
  // records fallthrough instead of creating missions or purchasing inference.
  await db.query(`create role anon nologin;create role authenticated nologin;create role service_role nologin;
   create table work_projects(id uuid primary key,actor_id uuid,chat_id uuid,active_mission_id uuid,status text,phase text,organization_version int,deadline timestamptz,approved_hash text,approval_hash text,objective text,clarifications text,lease uuid,lease_until timestamptz,progress_since timestamptz,cycles int,max_cycles int,max_missions int,token_allowance bigint);
   create table project_organization_authority(project_id uuid primary key,owner_id uuid,objective_hash text,ceiling_microusd bigint);
   create table agent_missions(id uuid primary key,project_id uuid,status text,project_kind text,calls int,actual_tokens bigint,reserved_tokens bigint);
   create table mission_assignments(id uuid primary key,mission_id uuid,role text,status text,lease uuid,lease_until timestamptz,attempts int,result jsonb);
   create table agent_tasks(id uuid primary key,status text,external jsonb);
   create table benchmark_native_spending_approvals(id uuid primary key,task_id uuid,project_id uuid,account_id uuid,owner_id uuid,actor_id uuid,chat_id uuid,mission_assignment_id uuid,trial_id uuid,revoked_at timestamptz,consumed_at timestamptz,deadline timestamptz,developer_authority jsonb,previous_developer_approval_id uuid);
   create table benchmark_budget_accounts(id uuid primary key,arm text,developer_project_id uuid,developer_task_id uuid,owner_actor_id uuid,frozen_at timestamptz,spent_tokens bigint);
   create table benchmark_budget_calls(id uuid primary key,account_id uuid,state text,actual_tokens bigint);
   create table benchmark_execution_grants(id uuid primary key,developer_approval_id uuid,account_id uuid,deadline timestamptz,revoked_at timestamptz);
   create table benchmark_lifecycle_proposals(id text primary key,project_id uuid,task_id uuid,owner_id uuid,created_at timestamptz,expires_at timestamptz,proposal jsonb,checkpoint jsonb);
   create table benchmark_lifecycle_decisions(proposal_id text primary key,decision text);
   create table project_coding_capacity_authority(project_id uuid primary key);
   create table fixture_schedule_calls(project_id uuid,lease uuid);
   create function project_org_direct_package_evidence(uuid) returns jsonb language sql as $$select null::jsonb$$;
   create function project_org_package_execution_required(uuid) returns boolean language sql as $$select false$$;
   create function project_org_schedule_before_exception_recovery(p_project uuid,p_lease uuid) returns jsonb language plpgsql as $$begin
    if not exists(select 1 from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now()) then raise exception 'Project lease required';end if;
    insert into fixture_schedule_calls values(p_project,p_lease);return jsonb_build_object('existingScheduler',true);
   end$$;`);
  const predecessor=readFileSync('tests/fixtures/native-owner-proposal-scheduler-before-wait.sql','utf8');
  await db.query(predecessor);
  await db.query('revoke all on function project_org_schedule(uuid,uuid) from public,anon,authenticated;grant execute on function project_org_schedule(uuid,uuid) to service_role');
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
  const ids=Object.fromEntries(['project','mission','task','approval','account','grant','owner','actor','chat','lease'].map(k=>[k,randomUUID()]));
  const scope='a'.repeat(64),checkpointSha='b'.repeat(40),offerId='c'.repeat(64),objective='Continue the existing application from authenticated unverified WIP.';
  const deadline=(await one("select now()+interval '1 hour' value")).value;
  const limits={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:12,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'3710000'};
  const binding={projectId:ids.project,taskId:ids.task,scopeHash:scope};
  const proposal={version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',binding,checkpointSha,current:{...limits,expiresAt:new Date(deadline).getTime()}};
  const checkpoint={kind:'native-unverified-wip',authorityKind:'ordinary-developer',verification:'unverified',...binding,approvalId:ids.approval,grantId:ids.grant,approvedScopeHash:scope,runId:'47247852476',checkpointSha};
  await db.query("insert into work_projects values($1,$2,$3,$4,'running','development',1,$5,$6,$6,$7,'',$8,now()+interval '5 minutes',now()-interval '20 minutes',1,8,120,600000)",[ids.project,ids.actor,ids.chat,ids.mission,deadline,scope,objective,ids.lease]);
  await db.query('insert into project_organization_authority values($1,$2,$3,300000000)',[ids.project,ids.owner,createHash('sha256').update(objective).digest('hex')]);
  await db.query("insert into agent_missions values($1,$2,'blocked','development',8,100000,100000)",[ids.mission,ids.project]);
  await db.query("insert into mission_assignments values($1,$2,'development','failed',null,null,1,$3)",[ids.task,ids.mission,{detail:'Four remaining native calls cannot cover eight minimum lifecycle calls.'}]);
  await db.query("insert into agent_tasks values($1,'blocked',$2)",[ids.task,{developerApprovalId:ids.approval,receipt:{outcome:'BLOCKED',run_id:47247852476}}]);
  await db.query("insert into benchmark_budget_accounts values($1,'developer',$2,$3,$4,null,100000)",[ids.account,ids.project,ids.task,ids.actor]);
  await db.query('insert into benchmark_native_spending_approvals values($1,$2,$3,$4,$5,$6,$7,$2,null,null,now()-interval \'2 minutes\',$8,$9,null)',[ids.approval,ids.task,ids.project,ids.account,ids.owner,ids.actor,ids.chat,deadline,{binding:{scopeHash:scope},limits}]);
  await db.query("insert into benchmark_budget_calls values($1,$2,'settled',100000)",[randomUUID(),ids.account]);
  await db.query('insert into benchmark_execution_grants values($1,$2,$3,$4,null)',[ids.grant,ids.approval,ids.account,deadline]);
  await db.query("insert into benchmark_lifecycle_proposals values($1,$2,$3,$4,now()-interval '1 minute',now()+interval '10 minutes',$5,$6)",[offerId,ids.project,ids.task,ids.owner,proposal,checkpoint]);
  const schedule=async(lease=ids.lease)=>{await db.query('set role service_role');try{return (await one('select project_org_schedule($1,$2) value',[ids.project,lease])).value;}finally{await db.query('reset role');}};
  assert.deepEqual(await schedule(),{existingScheduler:true},'Before correction the current owner proposal still reaches management scheduling');
  await db.query('truncate fixture_schedule_calls');
  const tables=['work_projects','project_organization_authority','agent_missions','mission_assignments','agent_tasks','benchmark_native_spending_approvals','benchmark_budget_accounts','benchmark_budget_calls','benchmark_execution_grants','benchmark_lifecycle_proposals','benchmark_lifecycle_decisions'];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await db.query('select to_jsonb(t) value from '+table+' t order by to_jsonb(t)::text')).rows.map(r=>r.value)])));
  const before=await snapshot(),access=await one("select prosecdef,proacl,proconfig from pg_proc where oid='project_org_schedule(uuid,uuid)'::regprocedure");
  await db.query(readFileSync('supabase/migrations/20261204031500_pending_native_owner_proposal_wait.sql','utf8'));
  assert.deepEqual(await snapshot(),before,'Installing the wait changes no proposal, authority, task, charge or clock');
  assert.deepEqual(await one("select prosecdef,proacl,proconfig from pg_proc where oid='project_org_schedule(uuid,uuid)'::regprocedure"),access);
  const expected={waiting:true,detail:'Native development is awaiting the owner decision on its saved lifecycle proposal.'};
  for(let i=0;i<3;i++)assert.deepEqual(await schedule(),expected);
  assert.equal((await one('select count(*)::int n from fixture_schedule_calls')).n,0,'Repeated polls purchase no management and preserve the active pointer');
  assert.deepEqual(await snapshot(),before);
  await assert.rejects(()=>schedule(randomUUID()),/Project lease required/);
  for(const role of ['anon','authenticated','service_role']){await db.query('set role '+role);await assert.rejects(()=>db.query('select project_org_native_owner_proposal_pending($1)',[ids.project]),{code:'42501'});await db.query('reset role');}
  const negative=async(label,change)=>{await db.query('begin');try{await change();assert.deepEqual(await schedule(),{existingScheduler:true},label);assert.equal((await one('select count(*)::int n from fixture_schedule_calls')).n,1,label+' reaches only the existing scheduler');}finally{await db.query('rollback');}assert.deepEqual(await snapshot(),before,label+' probe preserves all saved state');};
  await negative('stale run checkpoint',()=>db.query("update agent_tasks set external=jsonb_set(external,'{receipt,run_id}','47247852477') where id=$1",[ids.task]));
  await negative('rejected current offer',()=>db.query("insert into benchmark_lifecycle_decisions values($1,'rejected')",[offerId]));
  await negative('consumed offer',()=>db.query("insert into benchmark_lifecycle_decisions values($1,'approved')",[offerId]));
  await negative('successor already exists',()=>db.query('insert into benchmark_native_spending_approvals(id,previous_developer_approval_id) values($1,$2)',[randomUUID(),ids.approval]));
  await negative('expired offer',()=>db.query("update benchmark_lifecycle_proposals set expires_at=now()-interval '1 second' where id=$1",[offerId]));
  await negative('changed current call limit',()=>db.query("update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{limits,developmentCalls}','16') where id=$1",[ids.approval]));
  await negative('changed current expiry',()=>db.query("update benchmark_execution_grants set deadline=deadline-interval '1 second' where id=$1",[ids.grant]));
  await negative('older undecided offer cannot override newer rejected offer',async()=>{const id='d'.repeat(64);await db.query("insert into benchmark_lifecycle_proposals select $2,project_id,task_id,owner_id,now(),expires_at,proposal,checkpoint from benchmark_lifecycle_proposals where id=$1",[offerId,id]);await db.query("insert into benchmark_lifecycle_decisions values($1,'rejected')",[id]);});
  assert.deepEqual(await snapshot(),before);assert.equal((await one('select count(*)::int n from fixture_schedule_calls')).n,0);
  // A renewed, consumed WIP approval can fail before any new proposal exists.
  // It must not enter management merely because the earlier offer is decided.
  await db.query('alter table benchmark_native_spending_approvals add column developer_proposal_id text;alter table benchmark_lifecycle_decisions add column developer_approval_id uuid,add column owner_id uuid');
  await db.query(readFileSync('supabase/migrations/20261206182000_retained_native_build_wait.sql','utf8'));
  const renewed=randomUUID(),renewedGrant=randomUUID();
  await db.query(`insert into benchmark_native_spending_approvals(id,task_id,project_id,account_id,owner_id,actor_id,chat_id,mission_assignment_id,trial_id,revoked_at,consumed_at,deadline,developer_authority,previous_developer_approval_id,developer_proposal_id)
   select $2,task_id,project_id,account_id,owner_id,actor_id,chat_id,mission_assignment_id,trial_id,revoked_at,now(),deadline,
   developer_authority||jsonb_build_object('checkpoint',$3::jsonb),id,$4 from benchmark_native_spending_approvals where id=$1`,[ids.approval,renewed,checkpoint,offerId]);
  await db.query('insert into benchmark_lifecycle_decisions(proposal_id,decision,developer_approval_id,owner_id) values($1,\'approved\',$2,$3)',[offerId,renewed,ids.owner]);
  await db.query('insert into benchmark_execution_grants values($1,$2,$3,$4,null)',[renewedGrant,renewed,ids.account,deadline]);
  await db.query('update agent_tasks set external=$2 where id=$1',[ids.task,{developerApprovalId:renewed,receipt:{outcome:'BLOCKED',run_id:47674797391,checks:{build:'failure'},tested_head_sha:null,reviewed_head_sha:null}}]);
  const retainedBefore=await snapshot();
  const retainedExpected={waiting:true,detail:'Retained native build failed; authenticated recovery evidence is required before management scheduling.'};
  for(let i=0;i<3;i++)assert.deepEqual(await schedule(),retainedExpected);
  assert.deepEqual(await snapshot(),retainedBefore);
  assert.equal((await one('select count(*)::int n from fixture_schedule_calls')).n,0);
  await assert.rejects(()=>schedule(randomUUID()),/Project lease required/);
  const retainedNegative=async(label,change)=>{await db.query('begin');try{await change();assert.deepEqual(await schedule(),{existingScheduler:true},label);}finally{await db.query('rollback');}assert.deepEqual(await snapshot(),retainedBefore);};
  await retainedNegative('not an authenticated decision',()=>db.query("update benchmark_lifecycle_decisions set decision='rejected' where proposal_id=$1",[offerId]));
  await retainedNegative('not a later failed run',()=>db.query("update agent_tasks set external=jsonb_set(external,'{receipt,run_id}','47247852476') where id=$1",[ids.task]));
  await retainedNegative('not a build failure',()=>db.query("update agent_tasks set external=jsonb_set(external,'{receipt,checks,build}','\"success\"') where id=$1",[ids.task]));
  await retainedNegative('checkpoint changed',()=>db.query("update benchmark_native_spending_approvals set developer_authority=developer_authority-'checkpoint' where id=$1",[renewed]));
  await retainedNegative('successor already exists',()=>db.query('insert into benchmark_native_spending_approvals(id,previous_developer_approval_id) values($1,$2)',[randomUUID(),renewed]));
  // Reproduce the newer nested capacity receipt and twelve settled calls
  // in disposable PostgreSQL. The old predicate falls through.
  const envelope={kind:'authenticated-retained-wip-capacity',version:1,retainedWip:checkpoint,capacitySourceStateHash:'e'.repeat(64)};
  const marker={version:'authenticated-retained-wip-capacity-v1',proposalId:offerId,capacitySourceStateHash:envelope.capacitySourceStateHash};
  await db.query('update benchmark_lifecycle_proposals set checkpoint=$2 where id=$1',[offerId,envelope]);
  await db.query("update benchmark_native_spending_approvals set developer_authority=developer_authority||jsonb_build_object('retainedCapacityEvidence',$2::jsonb,'retainedCapacityAmendment',$3::jsonb) where id=$1",[renewed,envelope,marker]);
  await db.query("update agent_tasks set external=jsonb_set(external,'{receipt,run_id}','47856811505') where id=$1",[ids.task]);
  await db.query("delete from benchmark_budget_calls where account_id=$1",[ids.account]);
  for(const tokens of [8000,9000,10000,12000,13000,14000,15000,13788,7481,10006,11390,16573])await db.query("insert into benchmark_budget_calls values($1,$2,'settled',$3)",[randomUUID(),ids.account,tokens]);
  await db.query("update benchmark_budget_accounts set spent_tokens=140238 where id=$1",[ids.account]);
  assert.equal((await one("select sum(actual_tokens)::int n from benchmark_budget_calls where account_id=$1",[ids.account])).n,140238);
  await db.query("update agent_missions set calls=12,actual_tokens=140238,reserved_tokens=140238 where id=$1",[ids.mission]);
  assert.deepEqual(await schedule(),{existingScheduler:true});
  await db.query('truncate fixture_schedule_calls');
  const nestedBefore=await snapshot();
  await db.query(readFileSync('supabase/migrations/20261207160000_retained_native_build_wait_scope.sql','utf8'));
  assert.deepEqual(await snapshot(),nestedBefore);
  for(let i=0;i<3;i++)assert.deepEqual(await schedule(),retainedExpected);
  assert.deepEqual(await snapshot(),nestedBefore);
  assert.equal((await one('select count(*)::int n from fixture_schedule_calls')).n,0);
  for(const key of ['retainedCapacityEvidence','retainedCapacityAmendment']){
   await db.query('begin');try{
    await db.query('update benchmark_native_spending_approvals set developer_authority=developer_authority-$2::text where id=$1',[renewed,key]);
    assert.deepEqual(await schedule(),{existingScheduler:true});
   }finally{await db.query('rollback');}
  }
  assert.deepEqual(await snapshot(),nestedBefore);
  for(const role of ['anon','authenticated','service_role']){await db.query('set role '+role);await assert.rejects(()=>db.query('select project_org_retained_native_build_wait($1)',[ids.project]),{code:'42501'});await db.query('reset role');}
  console.log('NATIVE_OWNER_PROPOSAL_WAIT_PASS: exact pending WIP offer stops management without changing authority, active mission, charges or clocks; stale, decided, successor, expired and changed limits fall through; no owner approval executed');
 }finally{
  await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
 }
});
