import test from 'node:test';
import assert from 'node:assert/strict';
import {fork,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {createUncommissionedResearchFixture} from './helpers/assert-uncommissioned-smart-claim.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('SMART commissioning reconciles durable contracts atomically and preserves dependency execution',{timeout:600000},async()=>{
 const port=Number(process.env.KATIE_TEST_PG_PORT||55508);
 const env={...process.env,KATIE_TEST_PG_PORT:String(port),KATIE_TEST_PG_TCP:'1',KATIE_TEST_SMART_IDEMPOTENCY:'1',TZ:'UTC',PGTZ:'UTC'};
 for(const flag of ['DIRECTOR_ONE_SHOT','ORG_AMENDMENTS','BLOCKED_OWNER_RECOVERY','UNCOMMISSIONED_SMART_CLAIM','COMPLETION_CONTROLS','AMENDMENT_SUCCESSOR','CAPACITY_RENEWAL','LIFECYCLE_AUTHORIZATION','ORDINARY_AUTHORITY','PROJECT_ORGANIZATION','MISSION79_RETRY','MISSION79_WATCHDOG','MISSION80_CONTINUATION','MISSION80_WATCHDOG','MISSION82_INDEPENDENT','ORIGINAL_BOUNDED_RECOVERY','CONTEXT_90_RETEST','FOLLOWUP_M95','CODING_CAPACITY','SINGLE_PACKAGE_CONTINUATION'])env['KATIE_TEST_'+flag]='1';
 delete env.NODE_TEST_CONTEXT;
 const child=fork('tests/blocked-owner-committed-concurrency.test.mjs',[],{execArgv:[],env,detached:true,stdio:['ignore','pipe','pipe','ipc']});
 let output='',ready=false,dataDir;const clients=[];
 child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture startup timed out: '+output.slice(-5000))),480000);
   child.once('exit',code=>{clearTimeout(timer);reject(Error('Fixture exited '+code+': '+output.slice(-8000)));});
   child.on('message',m=>{if(m?.kind==='smart-idempotency-ready'){clearTimeout(timer);ready=true;resolve();}});
  });
  for(let i=0;i<3;i++){const c=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await c.connect();clients.push(c);}
  const [db,rival,observer]=clients;dataDir=(await db.query('show data_directory')).rows[0].data_directory;
  const c=await createUncommissionedResearchFixture(db);const s=await c.session();await db.query('reset role');
  // Match the instruction binding that the public commissioning transaction persists.
  await db.query('update mission_assignments set instruction=$2 where id=$1',[c.plan.id,c.contract.instruction]);
  const args=[s.job,s.lease,c.coder.id,'plan',c.contract,null,null,c.plan.id];
  const call=(client,values=args)=>client.query('select project_smart_contract($1,$2,$3,$4,$5,$6,$7,$8) id',values);
  await db.query('begin');
  await call(db);
  await assert.rejects(()=>call(db),error=>error.code==='23505','baseline duplicate is the demonstrated production constraint failure');
  await db.query('rollback');
  await db.query(readFileSync('supabase/migrations/20261130140000_smart_contract_replay.sql','utf8'));
  // Hold the first real RPC transaction while the competing backend waits.
  await db.query('begin');const first=(await call(db)).rows[0].id;
  const pid=(await rival.query('select pg_backend_pid() pid')).rows[0].pid;
  let settled=false;const second=call(rival).then(r=>{settled=true;return r;});
  let waiting=false;
  for(let i=0;i<100;i++){const row=(await observer.query('select wait_event_type,wait_event from pg_stat_activity where pid=$1',[pid])).rows[0];if(row?.wait_event_type==='Lock'){waiting=true;break;}await sleep(20);}
  assert.equal(waiting,true,'second actual backend must wait on the shared transaction lock');assert.equal(settled,false);
  await db.query('commit');assert.equal((await second).rows[0].id,first);
  const before=(await db.query('select to_jsonb(c) row from project_worker_contracts c where id=$1',[first])).rows[0].row;
  assert.equal((await call(db)).rows[0].id,first);
  await assert.rejects(()=>call(db,[...args.slice(0,4),{...c.contract,tokens:6000},...args.slice(5)]),/Existing SMART contract conflicts/);
  assert.deepEqual((await db.query('select to_jsonb(c) row from project_worker_contracts c where id=$1',[first])).rows[0].row,before);
  assert.equal((await db.query('select count(*)::int n from project_worker_contracts where target_assignment=$1',[c.plan.id])).rows[0].n,1);
  await assert.rejects(()=>call(db,[s.job,'00000000-0000-4000-8000-000000000000',...args.slice(2)]),/Live management assignment required/);
  assert.equal((await db.query('select count(*)::int n from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1',[c.project])).rows[0].n,0);
  for(const [table,sql,values] of [
   ['project_organization_nodes',"update project_organization_nodes set tools=array[]::text[] where id=$1",[c.coder.id]],
   ['project_organization_nodes',"update project_organization_nodes set deadline=now()-interval '1 second' where id=$1",[c.coder.id]],
   ['managed_agents',"update managed_agents set archived=true where id=$1",[c.coder.agent_id]],
   ['managed_agents',"update managed_agents set version=version+1 where id=$1",[c.coder.agent_id]],
   ['work_projects',"update work_projects set approved_hash='changed-scope' where id=$1",[c.project]],
  ]){
   await db.query('begin');
   await db.query('alter table '+table+' disable trigger user');await db.query(sql,values);await db.query('alter table '+table+' enable trigger user');
   await assert.rejects(()=>call(db),/Existing SMART contract conflicts/);
   await db.query('rollback');
   assert.deepEqual((await db.query('select to_jsonb(c) row from project_worker_contracts c where id=$1',[first])).rows[0].row,before);
  }
  await assert.rejects(()=>call(db,[s.job,s.lease,c.reviewer.id,...args.slice(3)]),/Existing SMART contract conflicts/);
  // All three durable uniqueness keys use the same atomic reconciliation.
  const decision=(await db.query('select id from project_organization_decisions where project_id=$1 limit 1',[c.project])).rows[0].id;
  const work=(await db.query("insert into project_organization_work(project_id,node_id,decision_id,capability,instruction) values($1,$2,$3,'analysis','Read existing evidence') returning id",[c.project,c.coder.id,decision])).rows[0].id;
  const pkg=(await db.query("insert into project_work_packages(project_id,manager_id,worker_id,writer_id,reviewer_id,milestone_index,scope_hash,contract,contract_hash,paths,token_limit,ceiling_microusd,deadline,max_attempts,commissioned_by) values($1,$2,$3,$3,$4,0,'fixture-scope','{}','fixture-hash','{}',100000,1000000,$5,1,$6) returning id",[c.project,c.director.id,c.coder.id,c.reviewer.id,c.deadline,s.job])).rows[0].id;
  for(const binding of [[pkg,null,null],[null,work,null]]){
   const values=[...args.slice(0,5),...binding];
   const identity=(await call(db,values)).rows[0].id;
   assert.equal((await call(db,values)).rows[0].id,identity);
   await assert.rejects(()=>call(db,[...values.slice(0,4),{...c.contract,instruction:'Conflicting instruction'},...binding]),/Existing SMART contract conflicts/);
  }
  for(const state of ['running','completed']){
   await db.query('begin');
   await db.query('alter table mission_assignments disable trigger user');
   await db.query("update mission_assignments set status=$2,instruction=$3,result='{\"text\":\"Retained fixture result\"}' where id=$1",[c.plan.id,state,c.contract.instruction]);
   await db.query('alter table mission_assignments enable trigger user');
   await db.query("update project_organization_nodes set status='accepted',evidence='{\"receipt\":\"Retained fixture acceptance\"}' where id=$1",[c.coder.id]);
   const jobBefore=(await db.query('select to_jsonb(j) row from mission_assignments j where id=$1',[c.plan.id])).rows[0].row;
   const workerBefore=(await db.query('select to_jsonb(n) row from project_organization_nodes n where id=$1',[c.coder.id])).rows[0].row;
   await db.query('set role service_role');
   await c.decide(s,[{action:'authorize_assignment',assignmentId:c.plan.id,smart:c.contract}]);
   await db.query('reset role');
   assert.deepEqual((await db.query('select to_jsonb(j) row from mission_assignments j where id=$1',[c.plan.id])).rows[0].row,jobBefore);
   assert.deepEqual((await db.query('select to_jsonb(n) row from project_organization_nodes n where id=$1',[c.coder.id])).rows[0].row,workerBefore);
   await db.query('rollback');
  }
  assert.ok(output.includes('DEPENDENCY_READY_SMART_COMMISSIONING_NATIVE_PASS'));
  console.log('SMART_CONTRACT_COMMITTED_CONCURRENCY_REPLAY_CONFLICT_NATIVE_PASS');
 }finally{
  if(!ready)console.error(output.slice(-12000));
  for(const c of clients){await c.query('rollback').catch(()=>{});await c.end().catch(()=>{});}
  if(ready&&child.connected)child.send({kind:'smart-idempotency-finished'});
  await Promise.race([new Promise(r=>child.once('exit',r)),sleep(1200)]);try{process.kill(-child.pid,'SIGTERM');}catch{}
  if(dataDir)spawnSync((process.env.KATIE_TEST_PG_BIN||'/usr/lib/postgresql/16/bin')+'/pg_ctl',['-D',dataDir,'-m','immediate','-w','stop'],{timeout:15000});
 }
});
