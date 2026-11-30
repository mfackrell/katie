import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

export async function assertUnstartedResearchResume(db){
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261129213000_unstarted_research_management_resume.sql','utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 await db.query("insert into model_registry(provider_name,model_id,normalized_model_id,is_active,reasoning_tier,capability_status,pricing_status,routing_eligibility,capability_verified_at,pricing_verified_at,pricing_input_per_1m,pricing_output_per_1m) values('openai','research-resume-fixture','research-resume-fixture',true,'high','verified','verified','verified',now(),now(),2,8)");
 const c=await createUncommissionedResearchFixture(db),{one,project,mission,plan,actor,chat}=c;
 const failed=[],calls=[];
 const fail=async()=>{
  const s=await c.session();failed.push(s);
  const call=randomUUID();calls.push(call);
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,100) ok',[s.job,s.lease,call,'openai:research-resume-fixture'])).ok,true);
  await db.query('select finish_mission_call($1,100)',[call]);
  await db.query('reset role');
  await db.query("update mission_assignments set status='failed',attempts=1,lease=null,lease_until=null,detail='Scope grant exceeds approved parent' where id=$1",[s.job]);
  await db.query("update agent_missions set status='blocked',calls=1,actual_tokens=100,reserved_tokens=100,detail='Scope grant exceeds approved parent',created_at=now()-interval '10 minutes' where id=$1",[s.missionId]);
  await db.query('set role service_role');return s;
 };
 await fail();assert.equal((await c.schedule()).waiting,true);await fail();
 const blocked=await c.schedule();assert.equal(blocked.blocked,'Project management cannot achieve its objective within bounded retry authority');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:blocked.blocked}]);
 await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);
 await db.query('reset role');
 // Exact production shape: research expired while the project was held for
 // platform repair, with no worker admission, call, result or attempt.
 await db.query("update agent_missions set status='blocked',created_at=now()-interval '3 hours',deadline=now()-interval '1 hour',detail='Mission deadline reached. Inspect partial results; no new work will start.' where id=$1",[mission.id]);
 await db.query("update project_events set created_at=(select created_at from agent_missions where id=$2) where project_id=$1 and event='child'",[project,mission.id]);
 await db.query('set role service_role');
 const resume=(a=actor,ch=chat)=>db.query("select control_work_project($1,$2,$3,'resume') p",[project,a,ch]);
 const probe=async(action)=>{await db.query('savepoint resume_probe');try{return await action();}finally{await db.query('rollback to savepoint resume_probe');await db.query('release savepoint resume_probe');}};
 const reject=async(sql,args,pattern=/never-executed research checkpoint/)=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');await assert.rejects(resume,pattern);});
 await probe(async()=>{
  await db.query('reset role');
  await assert.rejects(()=>db.query("insert into benchmark_budget_accounts(experiment_id,arm,owner_actor_id,cap_tokens,developer_project_id,developer_task_id) values(null,'developer',$1,1000,$2,$3)",[actor,project,plan.id]),/Ordinary project account binding denied/);
 });
 await probe(()=>assert.rejects(()=>resume(randomUUID()),/query returned no rows/));
 await probe(()=>assert.rejects(()=>resume(actor,randomUUID()),/query returned no rows/));
 for(const [sql,args] of [
  ["update project_organization_authority set autonomous_execution=false where project_id=$1",[project]],
  ["update project_organization_authority set ceiling_microusd=ceiling_microusd+1 where project_id=$1",[project]],
  ["update project_organization_authority set owner_id=$2 where project_id=$1",[project,randomUUID()]],
  ["update project_organization_authority set objective_hash=repeat('a',64) where project_id=$1",[project]],
  ["update project_events set data=jsonb_set(data,'{terms,objective}','\"Different approved objective\"'::jsonb) where project_id=$1 and event='organization_financial_authority'",[project]],
  ["update mission_calls set status='uncertain' where id=$1",[calls[0]]],
  ["update mission_assignments set attempts=1 where id=$1",[plan.id]],
  ["update mission_assignments set result='{}' where id=$1",[plan.id]],
  ["update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[plan.id]],
  ["update agent_missions set repository_id=$2 where id=$1",[mission.id,c.repo]],
  ["update agent_missions set calls=1 where id=$1",[mission.id]],
  ["update agent_missions set reserved_tokens=1 where id=$1",[mission.id]],
  ["update agent_missions set routing_calls=1 where id=$1",[mission.id]],
  ["update agent_missions set result='{}' where id=$1",[mission.id]],
  ["update agent_missions set team=jsonb_set(team,'{0,version}','999') where id=$1",[mission.id]],
  ["update agent_missions set project_evidence=project_evidence||'{\"altered\":true}' where id=$1",[mission.id]],
  ["update agent_missions set objective='Changed source objective' where id=$1",[mission.id]],
  ["update agent_missions set detail='Actual worker failure' where id=$1",[mission.id]],
  ["update project_runs set binding='{}' where mission_id=$1",[mission.id]],
  ["delete from project_organization_assignments where assignment_id=$1",[plan.id]],
  ["delete from project_organization_assignments where assignment_id=$1",[failed[1].job]],
  ["update work_projects set token_allowance=token_allowance-1 where id=$1",[project]],
  ["update work_projects set deadline=now()-interval '1 second' where id=$1",[project]],
 ]){
  await reject(sql,args);
 }
 await probe(async()=>{
  await db.query('reset role');
  await db.query("update agent_missions set status='running',detail=null,deadline=now()+interval '1 hour' where id=$1",[mission.id]);
  const original=(await one('select deadline from agent_missions where id=$1',[mission.id])).deadline;
  await db.query('set role service_role');await resume();
  assert.deepEqual((await one('select deadline from agent_missions where id=$1',[mission.id])).deadline,original,'Unexpired internal window is not extended');
 });
 await probe(async()=>{
  await db.query('reset role');
  await db.query("update work_projects set deadline=now()+interval '30 minutes' where id=$1",[project]);
  await db.query("update project_events set data=jsonb_set(data,'{terms,deadline}',to_jsonb((select deadline from work_projects where id=$1))) where project_id=$1 and event='organization_financial_authority'",[project]);
  await db.query('set role service_role');await resume();
  assert.deepEqual((await one('select deadline from agent_missions where id=$1',[mission.id])).deadline,(await one('select deadline from work_projects where id=$1',[project])).deadline,'Internal renewal cannot outlive owner authorization');
 });
 const state=async()=>({
  calls:(await db.query('select c.* from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by c.id',[project])).rows,
  missions:(await db.query("select id,objective,project_evidence,team,calls,reserved_tokens,actual_tokens,max_calls,token_allowance from agent_missions where project_id=$1 order by id",[project])).rows,
  jobs:(await db.query('select j.* from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by j.id',[project])).rows,
  authority:await one('select * from project_organization_authority where project_id=$1',[project]),
  p:await one('select failures,repeated_errors,cycles,max_cycles,max_missions,token_allowance,deadline,approved_hash,approval_hash from work_projects where id=$1',[project])
 });
 const before=await state();
 const result=(await resume()).rows[0].p;
 assert.equal(result.status,'running');assert.equal(result.active_mission_id,mission.id);
 assert.deepEqual(await state(),before,'Recovery must preserve source, workers, charges, history, counters and owner limits');
 const recovered=await one('select * from agent_missions where id=$1',[mission.id]);
 assert.equal(recovered.status,'running');
 assert.equal(Math.round((+recovered.deadline-+(await one('select now() n')).n)/1000),7200);
 const audit=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'recovery'='unstarted-research-commissioning'",[project])).data;
 assert.equal(audit.sourceMissionId,failed[1].missionId);assert.equal(audit.checkpointMissionId,mission.id);
 assert.equal(audit.additionalPaidInference,0);assert.notEqual(audit.priorMissionDeadline,audit.missionDeadline);
 await probe(()=>assert.rejects(resume,/action is unavailable/));
 await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query("delete from project_events where project_id=$1 and event='resume'",[project]),/append-only/);});
 // Recovery buys one corrected management decision, not another two failures.
 const retry=await c.session();assert.ok(retry.job);
 await db.query('reset role');
 await db.query("update mission_assignments set status='failed',attempts=1,lease=null,lease_until=null where id=$1",[retry.job]);
 await db.query("update agent_missions set status='blocked',calls=1,detail='Repeated coordinator failure' where id=$1",[retry.missionId]);
 await db.query('set role service_role');
 assert.equal((await c.schedule()).blocked,blocked.blocked);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:blocked.blocked}]);
 await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);
 await probe(()=>assert.rejects(resume,/never-executed research checkpoint/));
 console.log('UNSTARTED_RESEARCH_MANAGEMENT_RESUME_NATIVE_PASS');
}
