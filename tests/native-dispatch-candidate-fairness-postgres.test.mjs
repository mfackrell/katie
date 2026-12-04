import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

test('native ownership is excluded before the generic recovery page limit',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL binaries are required');
 const root=mkdtempSync(join(tmpdir(),'katie-native-candidates-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=Number(process.env.KATIE_TEST_PG_PORT||55552),tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let started=false,db;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',tcp?`-h 127.0.0.1 -k '' -p ${port}`:`-h '' -k ${root} -p ${port}`,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  // This fixture tests the actual candidate SQL and its bounded selection. The
  // lifecycle's real per-task recovery guard is already covered separately;
  // record its selected IDs here without creating new recovery side effects.
  await db.query(`create role service_role nologin;
   create table work_projects(id uuid primary key,phase text,active_mission_id uuid,status text);
   create table agent_missions(id uuid primary key,project_id uuid references work_projects(id),status text);
   create table mission_assignments(id uuid primary key,mission_id uuid references agent_missions(id),role text,status text,available_at timestamptz,updated_at timestamptz,lease uuid,lease_until timestamptz);
   create table agent_tasks(id uuid primary key,status text,external jsonb,updated_at timestamptz);
   create table benchmark_native_spending_approvals(task_id uuid references agent_tasks(id),trial_id uuid,developer_authority jsonb,revoked_at timestamptz,consumed_at timestamptz,deadline timestamptz);
   create table project_organization_native_delegations(task_id uuid references agent_tasks(id));
   create table fixture_recovery_calls(ordinal bigint generated always as identity,task_id uuid);
   create function recover_project_development_dispatch(p_id uuid) returns boolean language plpgsql security invoker set search_path=public as $$begin insert into fixture_recovery_calls(task_id) values(p_id);return false;end$$;
   grant select,insert on all tables in schema public to service_role;
   grant usage on all sequences in schema public to service_role;`);
  const predecessor=readFileSync('supabase/migrations/20261027201000_development_dispatch_recovery.sql','utf8');
  const start=predecessor.indexOf('CREATE OR REPLACE FUNCTION public.project_dispatch_recovery_candidates()');
  const end=predecessor.indexOf('END $$;',start)+'END $$;'.length;
  assert.ok(start>=0&&end>start,'Install the exact existing production candidate function');
  await db.query(predecessor.slice(start,end));
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
  const candidate=async()=>{await db.query('set role service_role');try{return (await one('select project_dispatch_recovery_candidates() result')).result;}finally{await db.query('reset role');}};
  const selected=async()=>(await db.query('select task_id from fixture_recovery_calls order by ordinal')).rows.map(r=>r.task_id);
  const seed=async(offset)=>{
   const project=randomUUID(),mission=randomUUID(),task=randomUUID();
   await db.query("insert into work_projects values($1,'development',$2,'running')",[project,mission]);
   await db.query("insert into agent_missions values($1,$2,'running')",[mission,project]);
   await db.query("insert into mission_assignments values($1,$2,'development','waiting_external',now()-interval '1 hour',now()+$3*interval '1 second',null,null)",[task,mission,offset]);
   await db.query("insert into agent_tasks values($1,'dispatching','{}',now()+$2*interval '1 second')",[task,offset]);
   return task;
  };
  const native=[];
  for(let n=0;n<20;n++){
   const task=await seed(-1000+n);native.push(task);
   if(n<10)await db.query("insert into benchmark_native_spending_approvals values($1,null,'{}',case when $2 then now() end,case when $3 then now() end,now()-interval '1 day')",[task,n%2===0,n%2===1]);
   else await db.query('insert into project_organization_native_delegations values($1)',[task]);
  }
  const generic=await seed(-100),reconciliation=randomUUID();
  const external={projectId:randomUUID(),attempted:true,issueNumber:123};
  await db.query("insert into agent_tasks values($1,'submitted',$2,now())",[reconciliation,external]);
  const returned=await candidate();
  assert.deepEqual(returned,[{id:reconciliation,external}]);
  assert.deepEqual(await selected(),native,'Before the fix all twenty slots are occupied by native work');
  assert.ok(!(await selected()).includes(generic),'The eligible generic task is actually starved');
  await db.query('truncate fixture_recovery_calls restart identity');
  const tables=['work_projects','agent_missions','mission_assignments','agent_tasks','benchmark_native_spending_approvals','project_organization_native_delegations'];
  const snapshot=async()=>{const result={};for(const table of tables)result[table]=(await db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text')).rows.map(r=>r.row);return result;};
  const before=await snapshot(),access=await one("select prosecdef,proacl,proconfig from pg_proc where oid='project_dispatch_recovery_candidates()'::regprocedure");
  await db.query(readFileSync('supabase/migrations/20261204000500_native_dispatch_candidate_ownership.sql','utf8'));
  assert.deepEqual(await snapshot(),before,'Installing the selection correction changes no rows');
  assert.deepEqual(await one("select prosecdef,proacl,proconfig from pg_proc where oid='project_dispatch_recovery_candidates()'::regprocedure"),access,'Existing function privileges and security mode are preserved');
  assert.deepEqual(await candidate(),returned,'Existing reconciliation return is unchanged');
  assert.deepEqual(await selected(),[generic],'Native ownership is excluded before the twenty-row limit');
  assert.deepEqual(await snapshot(),before,'Native history, approval state and waiting tasks are untouched');
  // Neither benchmark trial ownership nor an approval lacking developer
  // authority is accidentally classified as ordinary-native ownership.
  const trial=await seed(-200),noAuthority=await seed(-199);
  await db.query("insert into benchmark_native_spending_approvals values($1,$2,'{}',null,null,now()+interval '1 day'),($3,null,null,null,null,now()+interval '1 day')",[trial,randomUUID(),noAuthority]);
  const ordinary=[trial,noAuthority,generic];
  for(let n=0;n<21;n++)ordinary.push(await seed(-90+n));
  await db.query('truncate fixture_recovery_calls restart identity');
  assert.deepEqual(await candidate(),returned);
  assert.deepEqual(await selected(),ordinary.slice(0,20),'Generic ordering and its existing twenty-row bound remain intact');
  console.log('NATIVE_DISPATCH_CANDIDATE_FAIRNESS_PASS: twenty native rows no longer hide generic recovery; both ownership sources, expired/revoked/consumed authority, generic ordering and unchanged reconciliation verified');
 }finally{
  await db?.end().catch(()=>{});
  if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
  rmSync(root,{recursive:true,force:true});
 }
});
