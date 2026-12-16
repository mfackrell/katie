import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

test('Director commissions both bound follow-ups of a settled changes_requested review once',{timeout:90000},async()=>{
 const bin=process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin';
 assert.ok(existsSync(join(bin,'initdb')),'Actual PostgreSQL required');
 const root=mkdtempSync(join(tmpdir(),'katie-revision-')),data=join(root,'data'),log=join(root,'postgres.log');
 const port=await new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const tcp=process.env.KATIE_TEST_PG_TCP==='1';
 const run=(name,args)=>{const r=spawnSync(join(bin,name),args,{encoding:'utf8',timeout:30000});assert.equal(r.status,0,[r.stderr,r.error?.message,existsSync(log)?readFileSync(log,'utf8'):''].filter(Boolean).join('\n'));};
 let db,started=false;
 try{
  run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run('pg_ctl',['-D',data,'-l',log,'-o',(tcp?"-h 127.0.0.1 -k ''":"-h '' -k "+root)+' -p '+port,'-w','start']);started=true;
  db=new pg.Client({host:tcp?'127.0.0.1':root,port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000});await db.connect();
  // Isolated cluster, synthetic account and jobs. Load production functions,
  // including the real Director lease, original contract and admission checks.
  const sql=name=>readFileSync('supabase/migrations/'+name+'.sql','utf8');
  const fn=(text,start,stop='$$;')=>{
   const i=text.indexOf(start),j=text.indexOf(stop,i);
   assert.ok(i>=0&&j>i,'Historical SQL boundary changed for '+start);
   return text.slice(i,j+stop.length);
  };
  const row=async(q,...params)=>(await db.query(q,params)).rows[0];
  const adm=sql('20261109215345_smart_worker_admission');
  const director=sql('20261128195641_direct_project_commissioning');
  const [project,mission,turn,leader,writer,reviewer,owner,account,pkg,dev,draft,review,revision,again,decision,lease,approval,proposal]=Array.from({length:18},()=>randomUUID());
  await db.query(`
   create role anon;create role authenticated;create role service_role;
   create table work_projects(id uuid,active_mission_id uuid,organization_version int default 1,status text default 'running',
    phase text default 'development',deadline timestamptz default now()+interval '3 hours',approved_hash text default 'scope',approval_hash text default 'scope',
    milestone_index int default 0,completion_contract jsonb default '{}',profile text default 'game',spec jsonb default '{"game":{}}',objective text default 'Game');
   create table agent_missions(id uuid,project_id uuid,project_kind text,project_evidence jsonb,team jsonb,status text default 'running',
    deadline timestamptz default now()+interval '3 hours',result text);
   create table mission_assignments(id uuid primary key,mission_id uuid,job_key text,role text,agent_id uuid,status text,instruction text,dependencies text[],
     result jsonb,payload jsonb default '{}',lease uuid,lease_until timestamptz,attempts int default 0);
   create table managed_agents(id uuid,version int default 1,config jsonb default '{"maxInputChars":16000}');
   create table project_organization_nodes(id uuid,project_id uuid,parent_id uuid,kind text,agent_id uuid,status text default 'active',
    tools text[] default array['analysis'],acceptance jsonb default '[]',deadline timestamptz default now()+interval '3 hours',
    objective text default 'Director',token_limit bigint default 60000,evidence jsonb,scope_paths text[],decision_needed boolean);
   create table project_organization_decisions(project_id uuid,node_id uuid,assignment_id uuid,decision jsonb,id uuid default gen_random_uuid());
   create table project_organization_assignments(assignment_id uuid,node_id uuid,contract_hash text);
   create table project_organization_scope_grants(node_id uuid,scope_hash text,paths text[]);
   create table project_work_package_attempts(package_id uuid,mission_id uuid);
   create table project_work_packages(id uuid,project_id uuid,manager_id uuid,worker_id uuid,writer_id uuid,reviewer_id uuid,
    scope_hash text default 'scope',status text default 'running',deadline timestamptz default now()+interval '3 hours',milestone_index int default 0);
   create table project_worker_contracts(id uuid default gen_random_uuid(),project_id uuid,manager_id uuid,worker_id uuid,decision_assignment uuid,
    package_id uuid,work_id uuid,target_assignment uuid unique,role text,contract jsonb,scope_hash text,parent_hash text,agent_version int,
    token_limit bigint,deadline timestamptz,max_assignments int);
   create table project_worker_admissions(assignment_id uuid primary key,contract_id uuid,fingerprint text,created_at timestamptz);
   create table mission_calls(id uuid,job_id uuid,status text,actual_tokens bigint,reserved_tokens bigint);
   create table benchmark_budget_calls(legacy_mission_call_id uuid,account_id uuid,state text,provider_request_id text,actual_tokens bigint,reserved_tokens bigint);
   create table benchmark_budget_accounts(id uuid,arm text,developer_task_id uuid,frozen_at timestamptz);
   create table benchmark_mission_bindings(mission_id uuid,account_id uuid,developer_project_id uuid);
   create table benchmark_native_spending_approvals(id uuid,account_id uuid,project_id uuid,task_id uuid,mission_assignment_id uuid,
    developer_proposal_id uuid,owner_id uuid,consumed_at timestamptz,deadline timestamptz,revoked_at timestamptz,
    developer_authority jsonb default '{"scopeHash":"scope","completionContract":{}}',previous_developer_approval_id uuid);
   create table benchmark_lifecycle_decisions(developer_approval_id uuid,proposal_id uuid,owner_id uuid,decision text);
   create table benchmark_lifecycle_proposals(id uuid,project_id uuid,task_id uuid,owner_id uuid,proposal jsonb);
   create table project_package_completion_receipts(package_id uuid,project_id uuid);
   create function project_org_package_completion_limit(uuid,text,int) returns int language sql as $$select $3$$;
   create function project_provider_mode(uuid) returns boolean language sql as $$select false$$;
   create function project_canonical(jsonb) returns text language sql as $$select $1::text$$;
   create function project_org_remaining_tokens(uuid) returns bigint language sql as $$select token_limit from project_organization_nodes where id=$1$$;
   create function project_org_plan_ready(uuid) returns boolean language sql as $$select true$$;
  `);
  const smart=fn(adm,'create function project_smart_contract(');
  const [old,newRole]=[...director.slice(director.indexOf("('project_smart_contract(")).matchAll(/\$(?:old|new)\$([^\n]+?)\$(?:old|new)\$/g)].map(m=>m[1]);
  assert.ok(old&&newRole&&smart.includes(old)&&newRole.includes('project_director'));
  await db.query(fn(sql('20261109172739_project_management_hierarchy'),'create function project_org_principal('));
  await db.query(smart.replace(old,newRole));
  await db.query(sql('20261129214000_bound_readonly_smart_context'));
  await db.query(fn(adm,'create function project_smart_fingerprint('));
  await db.query(fn(adm,'create or replace function project_org_decide_hierarchy('));
  await db.query(fn(sql('20261109204356_director_work_packages'),'create function project_org_decide(')
   .replace('function project_org_decide(','function project_org_decide_before_director_recovery('));
  await db.query(fn(sql('20261201022000_provider_failure_checkpoint'),'CREATE OR REPLACE FUNCTION public.project_smart_admit(','$function$\n;'));
  await db.query(sql('20261216193000_delivery_revision_admission'));
  const findings=['Missing acceptance evidence','Fix the result summary'];
  const instructions=['Resolve these substantive independent findings: '+findings.join('\n'),'Independently inspect acceptance'];
  await row('insert into work_projects(id,active_mission_id) values($1,$2)',project,turn);
  await row("insert into agent_missions(id,project_id,project_kind,team) values($1,$2,'development',$3)",mission,project,
    JSON.stringify([writer,reviewer].map(id=>({id,version:1}))));
  await row("insert into agent_missions(id,project_id,project_kind,project_evidence) values($1,$2,'management',$3)",turn,project,{previousMissionId:mission});
  await row("insert into project_organization_nodes(id,project_id,parent_id,kind,agent_id) values($1,$2,null,'project_director',$1),($3,$2,$1,'worker',$3),($4,$2,$1,'worker',$4)",leader,project,writer,reviewer);
  await row('insert into managed_agents(id) values($1),($2)',writer,reviewer);
  await row('insert into project_work_package_attempts values($1,$2)',pkg,mission);
  await row('insert into project_work_packages(id,project_id,manager_id,worker_id,writer_id,reviewer_id) values($1,$2,$3,$4,$4,$5)',pkg,project,leader,writer,reviewer);
  await row('insert into benchmark_mission_bindings values($1,$2,$3)',mission,account,project);
  await row("insert into benchmark_budget_accounts values($1,'developer',$2,null)",account,dev);
  await row("insert into benchmark_native_spending_approvals values($1,$2,$3,$4,$4,$5,$6,now(),now()+interval '3 hours',null)",approval,account,project,dev,proposal,owner);
  await row("insert into benchmark_lifecycle_decisions values($1,$2,$3,'approved')",approval,proposal,owner);
  await row('insert into benchmark_lifecycle_proposals values($1,$2,$3,$4,$5)',proposal,project,dev,owner,
   {evidence:[{kind:'delegated-review-capacity-v1',packageId:pkg,plan:{version:'delivery-capacity-v2'}}]});
  await row(`insert into mission_assignments(id,mission_id,job_key,role,agent_id,status,instruction,dependencies,result) values
   ($2,$1,'implement','development',$3,'completed','Implement','{}','{}'),
   ($4,$1,'compose','compose',$3,'completed','Summarize','{implement}','{"text":"result"}'),
   ($5,$1,'review','review',$6,'completed',$7,'{compose}',$8),
   ($9,$1,'revision','revise',$3,'queued',$10,'{review}',null),
   ($11,$1,'review_again','review',$6,'queued',$7,'{revision}',null)`,
   mission,dev,writer,draft,review,reviewer,instructions[1],{verdict:'changes_requested',findings},revision,instructions[0],again);
  await row(`insert into mission_assignments(id,mission_id,job_key,role,agent_id,status,payload,lease,lease_until)
   values($1,$2,'management','work',$3,'running',$4,$5,now()+interval '10 minutes')`,decision,turn,leader,{organizationNodeId:leader},lease);
  await row("insert into project_organization_assignments select id,agent_id,encode(sha256(convert_to('[]','UTF8')),'hex') from mission_assignments where mission_id=$1",mission);
  await row("insert into mission_calls select gen_random_uuid(),id,'completed',2000,5000 from mission_assignments where id in($1,$2)",draft,review);
  await row("insert into benchmark_budget_calls select id,$1,'settled',id::text,actual_tokens,reserved_tokens from mission_calls",account);
  await row(`insert into project_worker_contracts(project_id,manager_id,worker_id,package_id,role,token_limit,max_assignments)
   values($1,$2,$3,$5,'compose',30000,1),($1,$2,$4,$5,'review',30000,1)`,project,leader,writer,reviewer,pkg);
  await row("insert into project_worker_admissions select j.id,c.id,project_smart_fingerprint(j),now() from mission_assignments j join project_worker_contracts c on j.role=c.role where j.status='completed'");
  const pending=async()=> (await row('select project_delivery_revision_pending($1) ok',mission)).ok;
  const decide=(cmds,key=lease)=>row('select project_org_decide_before_director_recovery($1,$2,$3) ok',decision,key,JSON.stringify(cmds));
  const admit=(job,tokens=30000)=>row('select project_smart_admit($1,$2)',job,tokens);
  const commands=[revision,again].map((id,i)=>({action:'authorize_assignment',assignmentId:id,smart:{
   instruction:instructions[i],parentObjective:'Director',objective:'Inspect '+i,deliverable:'Report',capability:'analysis',
   tokens:30000,maxAssignments:1,paths:[],deadline:new Date(Date.now()+3600000).toISOString(),
   acceptance:[{criterion:'traceability',evidence:'report'}],inventory:[{item:'review',contextChars:i?80000:34000}],
   estimate:{basis:'declared_inventory',tokens:30000,seconds:180,rationale:'one review',uncertainty:'findings'}}}));
  await db.query('set role service_role');
  assert.equal(await pending(),true);
  await assert.rejects(row('select * from project_delivery_revision_jobs($1)',mission),/permission denied/);
  await db.query('reset role;set role authenticated');
  await assert.rejects(pending(),/permission denied/);
  await db.query('reset role');
  for(const change of [
   "update benchmark_lifecycle_decisions set decision='rejected'",
   "update benchmark_lifecycle_proposals set proposal='{}'",
   "update benchmark_native_spending_approvals set revoked_at=now()",
   "update benchmark_budget_calls set state='reserved'",
   "update agent_missions set project_evidence='{}' where project_kind='management'",
   "update mission_assignments set result='{}' where job_key='review'",
   "update mission_assignments set dependencies='{}' where job_key='review_again'",
   "update mission_assignments set instruction='different' where job_key='revision'",
   "update mission_assignments set attempts=1 where job_key='revision'"
  ]){
   await db.query('begin;'+change);
   assert.equal(await pending(),false,change);
   await db.query('rollback');
  }
  assert.equal(await pending(),true);
  await assert.rejects(decide(commands,randomUUID()),/Live management assignment/);
  await assert.rejects(decide(commands.slice(0,1)),/both unchanged/);
  await assert.rejects(decide([commands[0],commands[0]]),/both unchanged/);
  for(const changes of [{instruction:'other'},{tokens:30001},{paths:['game.js']},{maxAssignments:2}]){
   const modified=structuredClone(commands);Object.assign(modified[1].smart,changes);
   await assert.rejects(decide(modified),/both unchanged/);
  }
  const overflow=structuredClone(commands);overflow[1].smart.inventory[0].contextChars=96001;
  await assert.rejects(decide(overflow),/estimated workload/);
  assert.equal(await pending(),true,'The first contract rolled back with the second');
  await assert.rejects(admit(revision),/Immediate manager/);
  assert.equal((await decide(commands)).ok,true);
  assert.equal(await pending(),false);
  await assert.rejects(decide(commands),/Live management assignment/);
  await row("update mission_assignments set status='running' where id=$1",revision);
  await admit(revision);
  await row("update mission_assignments set status='completed' where id=$1",revision);
  await row("update mission_assignments set status='running' where id=$1",again);
  await db.query("begin;update project_organization_decisions set decision='[]'");
  await assert.rejects(admit(again),/Immediate manager/);
  await db.query('rollback');
  await assert.rejects(admit(again,30001),/cumulative token authority/);
  await admit(again);
  await admit(again,0);
  assert.deepEqual((await db.query(`select j.job_key,c.target_assignment,c.package_id from mission_assignments j
   join project_worker_admissions a on a.assignment_id=j.id join project_worker_contracts c on c.id=a.contract_id order by j.job_key`)).rows,[
    {job_key:'compose',target_assignment:null,package_id:pkg},{job_key:'review',target_assignment:null,package_id:pkg},
    {job_key:'review_again',target_assignment:again,package_id:null},{job_key:'revision',target_assignment:revision,package_id:null}]);
 }finally{
  await db?.end().catch(()=>{});if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});
 }
});
