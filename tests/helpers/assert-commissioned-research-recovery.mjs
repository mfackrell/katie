import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

export async function assertCommissionedResearchRecovery(db,rival,observer){
 await db.query('reset role');
 // Restore the production default changed by the historical package fixture.
 await db.query('alter table agent_missions alter column created_at set default now()');
 const c=await createUncommissionedResearchFixture(db),{one,project,mission,plan,actor,chat}=c;
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const unrelated=randomUUID(),unrelatedActor=randomUUID(),unrelatedChat=randomUUID();
 await db.query('reset role');
 await db.query("insert into actors(id,name,actor_kind) values($1,'Unrelated owner','standard')",[unrelatedActor]);
 await db.query("insert into chats(id,actor_id,title) values($1,$2,'Unrelated request')",[unrelatedChat,unrelatedActor]);
 await db.query('select standalone_bind_scope($1,$2,$3)',[randomUUID(),unrelatedActor,unrelatedChat]);
 await db.query('set role service_role');
 await db.query('select create_work_project($1,$2,$3,$4,$5,$6)',[unrelated,'unrelated-'+unrelated,unrelatedActor,unrelatedChat,'Inspect unrelated application',c.repo]);
 await db.query("select control_work_project($1,$2,$3,'pause')",[unrelated,unrelatedActor,unrelatedChat]);
 assert.equal((await one("select control_work_project($1,$2,$3,'resume') p",[unrelated,unrelatedActor,unrelatedChat])).p.status,'running','unrelated ordinary resume remains available without a financial authority row');
 await db.query("select control_work_project($1,$2,$3,'pause')",[unrelated,unrelatedActor,unrelatedChat]);
 const authorizer=await c.session();
 await c.decide(authorizer,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 const claim=async()=> (await one('select claim_mission_work() c')).c;
 const planned=await claim();assert.equal(planned.job.id,plan.id);
 const pay=async(job,tokens=100)=>{
  const id=randomUUID();
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[job.id,job.lease,id,'openai:preparation-retry-fixture',tokens])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);return id;
 };
 await pay(planned.job,200);
 const children=[
  {key:'inspection',role:'work',agent_id:c.coder.agent_id,instruction:'Inspect existing source',payload:{capability:'analysis'},dependencies:[]},
  {key:'compose',role:'compose',agent_id:c.coder.agent_id,instruction:'Compose findings',payload:{},dependencies:['inspection']},
  {key:'review',role:'review',agent_id:c.reviewer.agent_id,instruction:'Review findings',payload:{},dependencies:['compose']},
 ];
 assert.equal((await one("select commit_mission_work($1,$2,$3,$4,'completed',null,null) ok",[plan.id,planned.job.lease,{text:'Retained paid planning evidence',output:{assignments:children,deliverable:'Reviewed findings'}},JSON.stringify(children)])).ok,true);
 const worker=await one("select * from mission_assignments where mission_id=$1 and job_key='inspection'",[mission.id]);
 const commissioner=await c.session();
 await db.query('reset role');
 const internalDeadline=(await one("update agent_missions set deadline=clock_timestamp()+interval '10 seconds' where id=$1 returning deadline",[mission.id])).deadline;
 await db.query('set role service_role');
 const smart={...c.contract,instruction:worker.instruction,estimate:{...c.contract.estimate,seconds:1},deadline:new Date(Date.parse(internalDeadline)-500).toISOString()};
 await c.decide(commissioner,[{action:'authorize_assignment',assignmentId:worker.id,smart}]);
 // Reproduce the persisted paid coordinator failure shape after successful
 // commissioning. No external inference is executed by this database fixture.
 await db.query('reset role');
 const pending=(await one("select pg_get_functiondef('project_smart_pending(uuid)'::regprocedure) body")).body;
 const dependencyGuard=` and not exists(select 1 from unnest(j.dependencies) dependency
  where not exists(select 1 from mission_assignments predecessor
   where predecessor.mission_id=j.mission_id and predecessor.job_key=dependency
    and predecessor.status='completed'))`;
 assert.ok(pending.includes(dependencyGuard));await db.query(pending.replace(dependencyGuard,''));
 await db.query('set role service_role');
 const failedSchedule=await c.schedule();const failedClaim=await claim();assert.equal(failedClaim.mission.id,failedSchedule.missionId);
 const failed={job:failedClaim.job.id,lease:failedClaim.job.lease,missionId:failedClaim.mission.id};await db.query('reset role');await db.query(pending);await db.query('set role service_role');await pay({id:failed.job,lease:failed.lease});
 const detail='Mission state operation failed: '+JSON.stringify({code:'23505',details:`Key (target_assignment)=(${worker.id}) already exists.`,hint:null,message:'duplicate key value violates unique constraint "project_worker_contracts_target_assignment_key"'});
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[failed.job,failed.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}])).ok,true);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await new Promise(r=>setTimeout(r,11000));
 assert.equal(await claim(),null,'blocked project does not execute while internal clock expires');
 assert.equal((await one('select status from agent_missions where id=$1',[mission.id])).status,'blocked');
 const resume=(client=db,a=actor,ch=chat)=>client.query("select control_work_project($1,$2,$3,'resume') p",[project,a,ch]);
 await db.query('reset role');
 const before=(await one(`select jsonb_build_object('plan',(select to_jsonb(j) from mission_assignments j where id=$2),
  'manager',(select to_jsonb(j) from mission_assignments j where id=$3),'authority',(select to_jsonb(a) from project_organization_authority a where project_id=$1),
  'missions',(select jsonb_agg(to_jsonb(m)-'status'-'deadline'-'detail'-'updated_at' order by id) from agent_missions m where project_id=$1),
  'calls',(select jsonb_agg(to_jsonb(call) order by call.id) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1)) snapshot`,[project,plan.id,failed.job])).snapshot;
 const preservation=async()=> (await one(`select jsonb_build_object(
  'project',(select to_jsonb(p)-'status'-'active_mission_id'-'detail'-'updated_at' from work_projects p where id=$1),
  'otherMissions',(select jsonb_agg(to_jsonb(m) order by id) from agent_missions m where project_id=$1 and id<>$2),
  'checkpoint',(select to_jsonb(m) from agent_missions m where id=$2),
  'nodes',(select jsonb_agg(to_jsonb(n) order by id) from project_organization_nodes n where project_id=$1),
  'bindings',(select jsonb_agg(to_jsonb(b) order by b.assignment_id) from project_organization_assignments b join project_organization_nodes n on n.id=b.node_id where n.project_id=$1),
  'admissions',(select jsonb_agg(to_jsonb(a) order by a.assignment_id) from project_worker_admissions a join project_worker_contracts c on c.id=a.contract_id where c.project_id=$1),
  'planContract',(select to_jsonb(c) from project_worker_contracts c where target_assignment=$3)) snapshot`,[project,mission.id,plan.id])).snapshot;
 const preserved=await preservation();
 const reject=async(sql,args=[])=>{
  await db.query('begin');
  const table=sql.match(/^update ([a-z_]+)/)?.[1];
  // Privileged fixture drift only: production mutation remains guarded.
  if(table)await db.query('alter table '+table+' disable trigger user');
  await db.query(sql,args);if(table)await db.query('alter table '+table+' enable trigger user');
  await db.query('set role service_role');
  await assert.rejects(()=>resume(),/not eligible|query returned no rows|action is unavailable|never-executed/);await db.query('rollback');
 };
 await db.query('set role service_role');
 await assert.rejects(()=>resume(db,randomUUID()),/query returned no rows/);
 await assert.rejects(()=>resume(db,actor,randomUUID()),/query returned no rows/);
 for(const action of ['pause','stop']){
  await db.query('begin');await db.query('set role service_role');
  await db.query('select control_work_project($1,$2,$3,$4)',[project,actor,chat,action]);
  await assert.rejects(()=>resume(),/not eligible|unavailable|never-executed|blocked or expired/);
  await db.query('rollback');
 }
 await db.query('reset role');
 await reject("update work_projects set status='paused' where id=$1",[project]);
 await reject("update project_organization_authority set autonomous_execution=false where project_id=$1",[project]);
 await reject("update managed_agents set archived=true where id=$1",[c.coder.agent_id]);
 await reject("update project_organization_nodes set tools=array[]::text[] where id=$1",[c.coder.id]);
 await reject("update managed_agents set version=version+1 where id=$1",[c.coder.agent_id]);
 await reject("update work_projects set approved_hash='changed-authority' where id=$1",[project]);
 await reject("update project_organization_nodes set deadline=now()-interval '1 second' where id=$1",[c.coder.id]);
 await reject("update project_worker_contracts set contract=contract-'capability' where target_assignment=$1",[worker.id]);
 await reject("update project_organization_assignments set node_id=$2 where assignment_id=$1",[worker.id,c.reviewer.id]);
 await reject("update mission_calls set actual_tokens=null where job_id=$1",[plan.id]);
 await reject("update mission_assignments set updated_at=clock_timestamp() where id=$1",[worker.id]);
 await reject("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 hour' where id=$1",[worker.id]);
 await db.query('begin');await db.query('set role service_role');
 const result=(await resume()).rows[0].p;assert.equal(result.active_mission_id,mission.id);assert.equal(result.status,'running');
 const pid=(await rival.query('select pg_backend_pid() pid')).rows[0].pid;
 await rival.query('set role service_role');let settled=false;const replay=resume(rival).then(r=>{settled=true;return r;});
 let waiting=false;for(let i=0;i<100;i++){if((await observer.query('select wait_event_type from pg_stat_activity where pid=$1',[pid])).rows[0]?.wait_event_type==='Lock'){waiting=true;break;}await new Promise(r=>setTimeout(r,20));}
 assert.ok(waiting);assert.equal(settled,false);await db.query('commit');assert.equal((await replay).rows[0].p.active_mission_id,mission.id);
 const audit=await one("select data from project_events where project_id=$1 and event='resume' and data->>'recovery'='commissioned-research-state-recovery'",[project]);
 assert.equal(audit.data.contracts.length,1);assert.equal(audit.data.contracts[0].prior.target_assignment,worker.id);
 assert.equal((await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n,before.missions.length);
 assert.deepEqual((await one('select to_jsonb(j) row from mission_assignments j where id=$1',[plan.id])).row,before.plan);
 assert.deepEqual((await one('select to_jsonb(j) row from mission_assignments j where id=$1',[failed.job])).row,before.manager);
 assert.deepEqual((await one('select to_jsonb(a) row from project_organization_authority a where project_id=$1',[project])).row,before.authority);
 await db.query('reset role');
 const retained=await preservation();
 assert.deepEqual(audit.data.priorCheckpoint,preserved.checkpoint);
 for(const key of ['project','otherMissions','nodes','bindings','admissions','planContract'])assert.deepEqual(retained[key],preserved[key],key+' preserved');
 const currentContract=(await one('select to_jsonb(c) row from project_worker_contracts c where target_assignment=$1',[worker.id])).row;
 const beforeContract=structuredClone(audit.data.contracts[0].prior),afterContract=structuredClone(currentContract);
 delete beforeContract.deadline;delete beforeContract.contract.deadline;delete afterContract.deadline;delete afterContract.contract.deadline;
 assert.deepEqual(afterContract,beforeContract,'only explicitly audited deadline fields change');
 for(const verb of ['update project_events set data=data','delete from project_events']){
  await db.query('begin');
  await assert.rejects(()=>db.query(verb+" where project_id=$1 and event='resume' and data->>'recovery'='commissioned-research-state-recovery'",[project]),/immutable|append-only/i);
  await db.query('rollback');
 }
 await db.query('set role service_role');
 assert.equal(await c.schedule(),null,'retained commissioned work proceeds without new manager inference');
 assert.deepEqual((await one('select jsonb_agg(to_jsonb(call) order by call.id) rows from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1',[project])).rows,before.calls);
 assert.deepEqual((await one("select jsonb_agg(to_jsonb(m)-'status'-'deadline'-'detail'-'updated_at' order by id) rows from agent_missions m where project_id=$1",[project])).rows,before.missions);
 const prior=audit.data.contracts[0].prior;
 assert.ok(Math.abs((Date.parse(audit.data.contracts[0].deadline)-Date.parse(result.updated_at))-(Date.parse(prior.deadline)-Date.parse(audit.data.blockedAt)))<3,'restore only unused blocked interval');
 await db.query('begin');await db.query('reset role');
 await db.query("update work_projects set progress_since=now()-interval '2 hours' where id=$1",[project]);
 await db.query('set role service_role');
 await db.query("select finish_work_project($1,$2,'wait',$3)",[project,await c.leaseProject(),{detail:'Waiting for retained commissioned research'}]);
 assert.equal((await one('select status from work_projects where id=$1',[project])).status,'running','existing watchdog recognizes restored checkpoint signature');
 await db.query('reset role');
 await db.query("update work_projects set progress_since=now()-interval '2 hours' where id=$1",[project]);
 await db.query('set role service_role');
 await db.query("select finish_work_project($1,$2,'wait',$3)",[project,await c.leaseProject(),{detail:'Same checkpoint remains stalled'}]);
 assert.equal((await one('select status from work_projects where id=$1',[project])).status,'blocked','unchanged checkpoint still reaches existing inactivity limit');
 await db.query('rollback');
 const advanced=await claim();assert.equal(advanced.job.id,worker.id);assert.equal(advanced.job.attempts,1);
 await pay(advanced.job,100);
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed',null,null) ok",[worker.id,advanced.job.lease,{text:'Verified source findings'}])).ok,true);
 const downstream=await c.session();
 const compose=await one("select * from mission_assignments where mission_id=$1 and job_key='compose'",[mission.id]);
 const renewed=(await one('select deadline from agent_missions where id=$1',[mission.id])).deadline;
 await c.decide(downstream,[{action:'authorize_assignment',assignmentId:compose.id,smart:{...smart,objective:'Compose bounded inspected findings',instruction:compose.instruction,deadline:new Date(renewed).toISOString()}}]);
 assert.equal((await claim()).job.id,compose.id,'normal new commissioning succeeds with original failed management retained');
 assert.deepEqual((await one('select to_jsonb(j) row from mission_assignments j where id=$1',[failed.job])).row,before.manager);
 console.log('COMMISSIONED_RESEARCH_RECOVERY_NATIVE_PASS');
}
