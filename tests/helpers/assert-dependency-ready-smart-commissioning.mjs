import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

export async function assertDependencyReadySmartCommissioning(db){
 const c=await createUncommissionedResearchFixture(db),{one,project,mission,plan}=c;
 await db.query('reset role');
 const downstream=randomUUID();
 await db.query(`insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,payload)
  values($1,$2,'dependent-compose','compose',$3,'Compose the completed source findings',$4,'{}')`,
  [downstream,mission.id,c.coder.agent_id,[plan.job_key]]);
 await db.query('set role service_role');
 const manager=await c.session();
 await c.decide(manager,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 const counts=await one(`select (select count(*) from agent_missions where project_id=$1)::int missions,
  (select count(*) from project_worker_contracts where project_id=$1)::int contracts,
  (select count(*) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1)::int calls`,[project]);
 // Prove the old scheduler incorrectly preempted a commissioned source worker.
 await db.query('savepoint old_dependency_scheduler');
 assert.ok((await c.schedule())?.missionId,'baseline prematurely starts another management mission');
 await db.query('rollback to savepoint old_dependency_scheduler');
 await db.query('release savepoint old_dependency_scheduler');
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261130141000_dependency_ready_smart_commissioning.sql','utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 await db.query('set role service_role');
 for(let repeat=0;repeat<3;repeat++)assert.equal(await c.schedule(),null,'waiting downstream work must not preempt source work');
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 assert.deepEqual(await one(`select (select count(*) from agent_missions where project_id=$1)::int missions,
  (select count(*) from project_worker_contracts where project_id=$1)::int contracts,
  (select count(*) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1)::int calls`,[project]),counts);
 await db.query('savepoint claim_source');
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const claimed=(await one('select claim_mission_work() c')).c;
 assert.equal(claimed?.job.id,plan.id,'commissioned source advances through the actual claimant');
 assert.equal(claimed.job.attempts,1);
 assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[plan.id])).n,1);
 await db.query('rollback to savepoint claim_source');await db.query('release savepoint claim_source');
 await db.query('reset role');
 for(const status of ['running','failed']){
  await db.query('savepoint predecessor_state');
  // Synthetic fixture state only; no model execution or acceptance is claimed.
  await db.query('alter table mission_assignments disable trigger user');
  await db.query('update mission_assignments set status=$2 where id=$1',[plan.id,status]);
  await db.query('alter table mission_assignments enable trigger user');
  await db.query('set role service_role');
  assert.equal(await c.schedule(),null,'noncompleted dependency cannot commission its consumer');
  await db.query('rollback to savepoint predecessor_state');await db.query('release savepoint predecessor_state');
 }
 await db.query('reset role');
 await db.query('alter table mission_assignments disable trigger user');
 await db.query("update mission_assignments set status='completed',result='{\"text\":\"Synthetic completed source evidence\"}' where id=$1",[plan.id]);
 await db.query('alter table mission_assignments enable trigger user');
 await db.query('set role service_role');
 const next=await c.schedule();assert.ok(next?.missionId,'completed dependency unlocks genuine downstream commissioning');
 assert.equal((await one('select count(*)::int n from project_worker_contracts where target_assignment=$1',[plan.id])).n,1);
 assert.equal((await one('select status from mission_assignments where id=$1',[downstream])).status,'queued');
 assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[downstream])).n,0);
 console.log('DEPENDENCY_READY_SMART_COMMISSIONING_NATIVE_PASS');
}
