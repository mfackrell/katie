import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

export async function assertWorkerResourceAdmission(db,rival){
 await db.query('reset role');
 await db.query('alter table agent_missions alter column created_at set default now()');
 const c=await createUncommissionedResearchFixture(db,{reviewerTools:['analysis','repository_review','research']}),{one,project,mission,plan,actor,chat}=c;
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const pay=async(job,tokens=100)=>{
  const id=randomUUID();assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[job.id,job.lease,id,'openai:preparation-retry-fixture',tokens])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);
 };
 const claim=async()=> (await one('select claim_mission_work() c')).c;
 const planner=await c.session();await c.decide(planner,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 const planned=await claim();assert.equal(planned.job.id,plan.id);await pay(planned.job);
 const children=[{key:'sources',role:'work',agent_id:c.reviewer.agent_id,instruction:'Research primary evidence',payload:{capability:'research'},dependencies:[]},
  {key:'compose',role:'compose',agent_id:c.coder.agent_id,instruction:'Compose findings',payload:{},dependencies:['sources']},
  {key:'review',role:'review',agent_id:c.reviewer.agent_id,instruction:'Review findings',payload:{},dependencies:['compose']}];
 await db.query("select commit_mission_work($1,$2,$3,$4,'completed',null,null)",[plan.id,planned.job.lease,{text:'Paid retained plan',output:{assignments:children,deliverable:'Reviewed findings'}},JSON.stringify(children)]);
 const worker=await one("select * from mission_assignments where mission_id=$1 and job_key='sources'",[mission.id]);
 const commissioner=await c.session();
 const underfunded={...c.contract,instruction:worker.instruction,capability:'research',tokens:7000,estimate:{...c.contract.estimate,tokens:5000}};
 await c.decide(commissioner,[{action:'authorize_assignment',assignmentId:worker.id,smart:underfunded}]);
 const attempted=await claim();assert.equal(attempted.job.id,worker.id);
 await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[worker.id,attempted.job.lease,randomUUID(),'openai:preparation-retry-fixture',40000]),/SMART cumulative token authority exhausted/);
 const detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,attempted.job.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 const manager=await c.session();await pay({id:manager.job,lease:manager.lease});
 const managementDetail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,{detail:managementDetail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await db.query('reset role');
 const oldContract=await one('select * from project_worker_contracts where target_assignment=$1',[worker.id]);
 const history=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager`,[project,manager.job]);
 await db.query(readFileSync('supabase/migrations/20261130203933_worker_resource_admission.sql','utf8'));
 await db.query('set role service_role');
 const resume=(who=actor,where=chat)=>db.query("select control_work_project($1,$2,$3,'resume') p",[project,who,where]);
 await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);
 for(const sql of [
  "update work_projects set deadline=now()-interval '1 second' where id=$1",
  "update project_organization_authority set ceiling_microusd=299000000 where project_id=$1",
  "update work_projects set approved_hash='unauthorized' where id=$1",
 ]){
  await db.query('begin');await db.query('reset role');await db.query(sql,[project]);await db.query('set role service_role');
  await assert.rejects(resume(),/not eligible/);await db.query('rollback');
 }
 const resumed=(await resume()).rows[0].p;assert.equal(resumed.active_mission_id,mission.id);assert.equal(resumed.cycles,0);
 assert.deepEqual(await one('select * from project_worker_contracts where target_assignment=$1',[worker.id]),oldContract,'resume cannot amend worker resources');
 const correction=await c.session();
 const hash=(await one("select encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex') hash from project_worker_contracts where id=$1",[oldContract.id])).hash;
 const amended={...underfunded,tokens:25000,estimate:{...underfunded.estimate,tokens:22000}};
 const decide=(smart,client=db,expectedContractHash=hash)=>client.query('select project_org_decide($1,$2,$3)',[correction.job,correction.lease,JSON.stringify([{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash,smart}])]);
 await assert.rejects(decide(amended,db,'0'.repeat(64)),/Resource amendment/);
 for(const smart of [{...amended,instruction:'Changed technical work'},{...amended,capability:'analysis'},
  {...amended,tokens:200000},{...amended,deadline:new Date(Date.parse(c.deadline)+3600000).toISOString()}])
  await assert.rejects(decide(smart),/Resource amendment|conflicts/);
 // Both contenders use the genuine lease-bound decision; only one may commit.
 await rival.query('set role service_role');
 const race=await Promise.allSettled([decide(amended),decide(amended,rival)]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 const changed=await one('select * from project_worker_contracts where id=$1',[oldContract.id]);
 const savedDecision=(await one('select decision from project_organization_decisions where assignment_id=$1',[correction.job])).decision;
 assert.deepEqual(savedDecision[0].smart,changed.contract,'The saved decision matches the corrected contract exactly');
 assert.equal(changed.token_limit,'25000');assert.equal(changed.id,oldContract.id);assert.equal(changed.worker_id,oldContract.worker_id);
 const retained=await one('select * from mission_assignments where id=$1',[worker.id]);
 assert.equal(retained.attempts,1);assert.equal(retained.status,'queued');assert.equal(retained.result.detail,detail);
 const events=(await db.query("select * from project_events where project_id=$1 and event='worker_resource_amended'",[project])).rows;
 assert.equal(events.length,1);assert.equal(events[0].data.priorContract.token_limit,7000);
 await db.query('reset role');
 await assert.rejects(db.query("update project_events set data='{}' where id=$1",[events[0].id]),/append-only/i);
 const after=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager`,[project,manager.job]);
 assert.deepEqual(after,history,'authorization, all charges, and failed management history are immutable');
 await db.query('set role service_role');
 await c.schedule();
 const executable=await claim();assert.equal(executable.job.id,worker.id);assert.equal(executable.job.attempts,2);
 const capacity=(await one('select mission_call_capacity($1,$2) c',[worker.id,executable.job.lease])).c;
 assert.equal(capacity.remainingTokens,25000);
 await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[worker.id,executable.job.lease,randomUUID(),'openai:preparation-retry-fixture',25001]),/SMART cumulative token authority exhausted/);
 await pay(executable.job,12000);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,executable.job.lease])).c.remainingTokens,13000);
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,executable.job.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 const paidCorrection=await c.session();
 const paidHash=(await one("select encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex') hash from project_worker_contracts where id=$1",[oldContract.id])).hash;
 await assert.rejects(c.decide(paidCorrection,[{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash:paidHash,smart:{...amended,tokens:30000}}]),/Resource amendment.*execution evidence/);
 assert.equal((await one('select token_limit from project_worker_contracts where id=$1',[oldContract.id])).token_limit,'25000');
 console.log('WORKER_RESOURCE_ADMISSION_PASS: retained identities, authenticated correction, concurrent lease fence, immutable history, exact worker capacity, no live inference');
}
