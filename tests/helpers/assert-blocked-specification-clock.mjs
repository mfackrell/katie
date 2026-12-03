import assert from 'node:assert/strict';
export async function assertBlockedSpecificationClock(db,c){
 const {project,child,manager,mission,one,install,probe,snapshot}=c;
 await db.query('reset role');
 // This disposable fixture executes in one transaction. Seed the observed
 // production chronology using timestamps only; no authorization field, usage,
 // verdict, attempt or result text is changed and no guard is disabled.
 for(const j of (await db.query('select j.id,j.mission_id,j.job_key,j.role,j.payload,m.project_kind from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1',[project])).rows){
  if(j.project_kind==='management')await db.query('update work_projects set active_mission_id=$2 where id=$1',[project,j.mission_id]);
  try{await db.query("update mission_assignments set created_at=created_at-interval '2 hours',updated_at=updated_at-interval '2 hours' where id=$1",[j.id]);}
  catch(error){throw Error('Clock fixture temporal setup rejected '+JSON.stringify(j)+': '+error.message);}
 }
 await db.query('update work_projects set active_mission_id=$2 where id=$1',[project,mission]);
 await db.query("update agent_missions set created_at=created_at-interval '2 hours',updated_at=updated_at-interval '2 hours' where project_id=$1",[project]);
 await db.query("update project_organization_authority set created_at=created_at-interval '2 hours' where project_id=$1",[project]);
 await db.query("update project_events set created_at=(select created_at from project_organization_authority where project_id=$1) where project_id=$1 and event='organization_financial_authority'",[project]);
 for(const table of ['project_worker_contracts','project_organization_decisions','project_organization_nodes'])await db.query('update '+table+" set created_at=created_at-interval '2 hours' where project_id=$1",[project]);
 await db.query("update project_worker_admissions a set created_at=a.created_at-interval '2 hours' from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=a.assignment_id and m.project_id=$1",[project]);
 await db.query("update project_organization_plans plan set updated_at=plan.updated_at-interval '2 hours' from project_organization_nodes node where node.id=plan.node_id and node.project_id=$1",[project]);
 await db.query("update mission_calls call set created_at=call.created_at-interval '2 hours',provider_receipt=case when call.provider_receipt->>'observedAt' is not null then jsonb_set(call.provider_receipt,'{observedAt}',to_jsonb(((call.provider_receipt->>'observedAt')::timestamptz-interval '2 hours')::text)) else call.provider_receipt end from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=call.job_id and m.project_id=$1",[project]);
 const block=await one("update project_events set created_at=now()-interval '27 minutes' where project_id=$1 and event='block' and not(id=any($2::uuid[])) returning id,created_at",[project,c.priorBlockIds]);
 await db.query("update work_projects set updated_at=(select created_at from project_events where id=$2),impediment=jsonb_build_object('step',phase,'impediment',detail) where id=$1",[project,block.id]);
 await db.query("update agent_missions set deadline=now()-interval '1 minute',status='blocked',detail='Mission deadline reached. Inspect partial results; no new work will start.',updated_at=now() where id=$1",[child]);
 const before=await snapshot();
 await install('20261203200500_restore_blocked_specification_interval.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installing elapsed-time projection changes no authority or saved work');
 const clock=async()=>(await one('select project_management_context_checkpoint_clock($1,$2,$3) value',[project,mission,child])).value;
 const projected=await clock();
 assert.ok(projected,'Exact expired zero-call coordination block has a retained interval');
 assert.equal(projected.blockEventId,block.id);assert.equal(projected.checkpointMissionId,child);assert.equal(projected.unusedMilliseconds,26*60*1000);
 const now=(await one('select now() now')).now;
 assert.equal(Date.parse(projected.deadline)-new Date(now).getTime(),26*60*1000);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await clock(),null,sql);});
 await negative("update work_projects set objective=objective||' changed' where id=$1",[project]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update mission_assignments set updated_at=now() where mission_id=$1 and role='review' and status='completed'",[child]);
 await negative('update mission_assignments set attempts=2 where id=$1',[manager.job]);
 await negative("update agent_missions set detail='Different failure' where id=$1",[child]);
 await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
 await negative("update mission_calls set status='uncertain' where job_id=(select id from mission_assignments where mission_id=$1 and job_key='review')",[child]);
 await negative("update agent_missions set deadline=now()-interval '30 minutes' where id=$1",[child]);
 await negative("update work_projects set deadline=now()+interval '2 minutes' where id=$1",[project]);
 await db.query('reset role');await db.query('set role authenticated');
 await probe(()=>assert.rejects(()=>clock(),/permission denied/));
 await db.query('reset role');await db.query('set role service_role');
 return {before,projected,block};
}
