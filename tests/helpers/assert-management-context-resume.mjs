import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

const failure='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
const rejection=/Project changed after management context preflight|Existing owner authority and one unused management preparation retry are required|Only an authorized, never-executed research checkpoint stranded by bounded commissioning failure can resume|This milestone is blocked or expired|Project action is unavailable|query returned no rows/;

export async function assertManagementContextResume(db){
 await db.query('reset role');
 // The historical continuation fixture predates these production corrections.
 // Qualify against the actual pause clock and revocable owner-binding rules.
 // Validate deferred accounting before DDL, following the existing receipt
 // qualification fixture. No constraint/trigger is disabled and no work commits.
 await db.query('set constraints all immediate');
 for(const name of ['20261028150650_project_paused_watchdog.sql','20261029153000_standalone_deleted_scope_history.sql','20261128204800_ordinary_mission_provider_receipts.sql'])
  await db.query(readFileSync('supabase/migrations/'+name,'utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 await db.query('set constraints all deferred');
 await db.query(readFileSync('supabase/migrations/20261130023000_management_context_preparation_resume.sql','utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 await db.query("insert into model_registry(provider_name,model_id,normalized_model_id,is_active,reasoning_tier,capability_status,pricing_status,routing_eligibility,capability_verified_at,pricing_verified_at,pricing_input_per_1m,pricing_output_per_1m) values('openai','preparation-retry-fixture','preparation-retry-fixture',true,'high','verified','verified','verified',now(),now(),2,8)");
 const c=await createUncommissionedResearchFixture(db,{deadlineMinutes:90}),{one,project,mission,plan,actor,chat}=c;
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const authorizer=await c.session();
 await c.decide(authorizer,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 const claim=async()=> (await one('select claim_mission_work() c')).c;
 const planned=await claim();assert.equal(planned.job.id,plan.id);
 const pay=async(job,tokens=100)=>{
  const id=randomUUID();
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[job.id,job.lease,id,'openai:preparation-retry-fixture',tokens])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);return id;
 };
 const planCall=await pay(planned.job,200);
 const children=[
  {key:'inspection',role:'work',agent_id:c.coder.agent_id,instruction:'Inspect the supplied existing source and record bounded improvement requirements.',payload:{capability:'analysis'},dependencies:[]},
  {key:'compose',role:'compose',agent_id:c.coder.agent_id,instruction:'Compose the source-grounded findings.',payload:{},dependencies:['inspection']},
  {key:'review',role:'review',agent_id:c.reviewer.agent_id,instruction:'Independently check the complete source-grounded findings.',payload:{},dependencies:['compose']},
 ];
 const planResult={text:'Bounded source inspection followed by composition and independent review.',output:{assignments:children,deliverable:'Reviewed research findings'}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,$4,'completed',null,null) ok",[plan.id,planned.job.lease,planResult,JSON.stringify(children)])).ok,true);
 const scheduled=await c.schedule();assert.ok(scheduled.missionId);
 const failedClaim=await claim();assert.equal(failedClaim.mission.id,scheduled.missionId);assert.equal(failedClaim.job.attempts,1);
 const manager=failedClaim.mission.id,job=failedClaim.job.id;
 const failedResult={detail:failure,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}};
 const fail=async(lease)=>one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[job,lease,failedResult]);
 assert.equal((await fail(failedClaim.job.lease)).ok,true);
 const count=async()=> (await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n;
 const beforeCount=await count();
 const blocked=await c.schedule();assert.match(blocked.blocked,/Management evidence could not be prepared/);
 assert.equal((await c.schedule()).blocked,blocked.blocked);assert.equal(await count(),beforeCount,'Preparation failure must not create manager retry missions');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:blocked.blocked}]);
 // Direct blocked resumption must not immediately spend its retry on a
 // watchdog clock that elapsed while deterministic preparation was broken.
 await db.query('savepoint blocked_preparation_clock');
 try{
  await db.query('reset role');
  await db.query("update work_projects set progress_since=now()-interval '2 hours' where id=$1",[project]);
  const blockedSnapshot=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
  const blockedHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',blockedSnapshot.id,blockedSnapshot.status,blockedSnapshot.active_mission_id,blockedSnapshot.updated_at])).digest('hex');
  await db.query('set role service_role');
  await db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,actor,chat,blockedHash]);
  assert.equal((await one('select to_jsonb(progress_since) stamp from work_projects where id=$1',[project])).stamp,blockedSnapshot.progress_since,'Resume does not rewrite progress history');
  await db.query("select finish_work_project($1,$2,'wait',$3)",[project,await c.leaseProject(),{detail:'The preserved management attempt is ready.'}]);
  assert.equal((await one('select status from work_projects where id=$1',[project])).status,'running','Authenticated blocked resume starts its existing watchdog interval');
 }finally{await db.query('rollback to savepoint blocked_preparation_clock');await db.query('release savepoint blocked_preparation_clock');}
 await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);
 const controlSnapshot=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 const controlHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',controlSnapshot.id,controlSnapshot.status,controlSnapshot.active_mission_id,controlSnapshot.updated_at])).digest('hex');
 const resume=(a=actor,ch=chat,hash=controlHash)=>db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4) p",[project,a,ch,hash]);
 const probe=async(action)=>{await db.query('savepoint preparation_probe');try{return await action();}finally{await db.query('rollback to savepoint preparation_probe');await db.query('release savepoint preparation_probe');}};
 await probe(()=>assert.rejects(()=>resume(actor,chat,null),rejection));
 await probe(()=>assert.rejects(()=>resume(actor,chat,'management-context-preparation-v1:'+'0'.repeat(64)),rejection));
 await probe(()=>assert.rejects(()=>resume(randomUUID()),rejection));
 await probe(()=>assert.rejects(()=>resume(actor,randomUUID()),rejection));
 for(const [sql,args] of [
  ["update work_projects set updated_at=clock_timestamp() where id=$1",[project]],
  ["update work_projects set active_mission_id=$2 where id=$1",[project,mission.id]],
  ["update work_projects set status='stopped' where id=$1",[project]],
  ["update project_organization_authority set owner_id=$2 where project_id=$1",[project,randomUUID()]],
  ["update standalone_owner_bindings set revoked_at=now() where owner_id=$1 and actor_id=$2 and chat_id=$3",[c.owner,actor,chat]],
  ["update project_organization_authority set ceiling_microusd=ceiling_microusd+1 where project_id=$1",[project]],
  ["update work_projects set token_allowance=token_allowance-1 where id=$1",[project]],
  ["update work_projects set deadline=now()-interval '1 second' where id=$1",[project]],
  ["update agent_missions set deadline=now()-interval '1 second' where id=$1",[manager]],
  ["update agent_missions set deadline=now()-interval '1 second' where id=$1",[mission.id]],
  ["update agent_missions set status='blocked',detail='Unrelated coordination failure with a live internal deadline' where id=$1",[mission.id]],
  ["update agent_missions set status='stopped' where id=$1",[mission.id]],
  ["update agent_missions set calls=1 where id=$1",[manager]],
  ["update agent_missions set routing_calls=1 where id=$1",[manager]],
  ["update agent_missions set reserved_tokens=1 where id=$1",[manager]],
  ["update agent_missions set actual_tokens=1 where id=$1",[manager]],
  ["update agent_missions set project_evidence=jsonb_set(project_evidence,'{previousMissionId}',to_jsonb($2::text)) where id=$1",[manager,randomUUID()]],
  ["update mission_assignments set attempts=2 where id=$1",[job]],
  ["update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[job]],
  ["update mission_assignments set result=jsonb_set(result,'{diagnostic,errorType}','\"DifferentError\"') where id=$1",[job]],
  ["update mission_assignments set detail='Unrelated failure' where id=$1",[job]],
  ["delete from project_organization_assignments where assignment_id=$1",[job]],
  ["update mission_calls set status='uncertain' where id=$1",[planCall]],
 ])await probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');await assert.rejects(resume,rejection);});
 // Genuine admitted usage cannot be relabelled as an unused preparation retry.
 await probe(async()=>{
  await db.query('reset role');const lease=randomUUID();
  await db.query("update work_projects set status='running' where id=$1",[project]);
  await db.query("update agent_missions set status='running' where id=$1",[manager]);
  await db.query("update mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[job,lease]);
  await db.query('set role service_role');await pay({id:job,lease});await fail(lease);
  await db.query('reset role');await db.query("update work_projects set status='paused' where id=$1",[project]);await db.query('set role service_role');
  assert.equal((await one('select project_management_context_preparation_failed($1) failed',[manager])).failed,false);
  await assert.rejects(resume,rejection);
 });
 const snapshot=async()=>({
  project:(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p,
  manager:(await one('select to_jsonb(m) m from agent_missions m where id=$1',[manager])).m,
  assignment:(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[job])).j,
  research:(await one('select to_jsonb(m) m from agent_missions m where id=$1',[mission.id])).m,
  researchJobs:(await db.query('select to_jsonb(j) j from mission_assignments j where mission_id=$1 order by id',[mission.id])).rows,
  contracts:(await db.query('select to_jsonb(c) c from project_worker_contracts c where project_id=$1 order by id',[project])).rows,
  admissions:(await db.query('select to_jsonb(a) a from project_worker_admissions a join mission_assignments j on j.id=a.assignment_id join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by a.assignment_id',[project])).rows,
  calls:(await db.query('select to_jsonb(c) c from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by c.id',[project])).rows,
  authority:(await one('select to_jsonb(a) a from project_organization_authority a where project_id=$1',[project])).a,
 });
 // Reproduce a technical phase clock expiring while the authenticated owner
 // pause prevents all admission. Move only local fixture timestamps; retain
 // the actual native plan completion, contract, admission and paid receipt.
 await probe(async()=>{
  await db.query('reset role');
  await db.query("update agent_missions set created_at=created_at-interval '2 hours',updated_at=updated_at-interval '2 hours' where project_id=$1",[project]);
  await db.query("update mission_assignments set created_at=created_at-interval '2 hours',updated_at=updated_at-interval '2 hours',heartbeat_at=heartbeat_at-interval '2 hours',available_at=available_at-interval '2 hours' where mission_id=any($1::uuid[])",[[mission.id,manager]]);
  for(const table of ['project_worker_contracts','project_organization_decisions','project_organization_nodes','project_runs','project_events'])
   await db.query('update '+table+" set created_at=created_at-interval '2 hours' where project_id=$1",[project]);
  await db.query("update project_organization_authority set created_at=created_at-interval '2 hours' where project_id=$1",[project]);
  for(const table of ['mission_calls','project_worker_admissions','project_organization_assignments']){
   const key=table==='mission_calls'?'job_id':'assignment_id';
   await db.query('update '+table+" set created_at=created_at-interval '2 hours' where "+key+' in(select j.id from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1)',[project]);
  }
  await db.query("update work_projects set created_at=created_at-interval '2 hours',updated_at=now()-interval '90 minutes' where id=$1",[project]);
  await db.query("update project_events set created_at=now()-interval '90 minutes' where project_id=$1 and event='pause'",[project]);
  await db.query("update agent_missions set deadline=now()-interval '30 minutes' where id=$1",[mission.id]);
  await db.query('set role service_role');
  assert.equal(await claim(),null,'Paused project cannot admit work while its internal clock expires');
  const expired=await snapshot();assert.equal(expired.research.status,'blocked');
  const hash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',project,expired.project.status,manager,expired.project.updated_at])).digest('hex');
  // This valid paused checkpoint is the regression: the former resume refused
  // it solely because the internal clock elapsed while no work was permitted.
  await db.query('savepoint paused_clock_positive');
  await resume(actor,chat,hash);
  await db.query('rollback to savepoint paused_clock_positive');await db.query('release savepoint paused_clock_positive');
  const pause=await one("select id,created_at from project_events where project_id=$1 and event='pause'",[project]);
  const rejectClock=async(sql,args=[])=>{
   await db.query('savepoint paused_clock_negative');
   try{
    await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');
    const state=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
    const currentHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',project,state.status,state.active_mission_id,state.updated_at])).digest('hex');
    await assert.rejects(()=>resume(actor,chat,currentHash),rejection);
   }finally{await db.query('rollback to savepoint paused_clock_negative');await db.query('release savepoint paused_clock_negative');}
  };
  for(const [sql,args] of [
   ["delete from project_events where id=$1",[pause.id]],
   ["insert into project_events(project_id,event,data,created_at) select project_id,event,data,created_at from project_events where id=$1",[pause.id]],
   ["update agent_missions set status='stopped' where id=$1",[mission.id]],
   ["update agent_missions set detail='A different execution failure' where id=$1",[mission.id]],
   ["update mission_assignments set result=null where id=$1",[plan.id]],
   ["update mission_assignments set updated_at=now() where id=$1",[plan.id]],
   ["delete from project_organization_assignments where assignment_id=$1",[plan.id]],
   ["update project_worker_admissions set created_at=now() where assignment_id=$1",[plan.id]],
   ["update project_worker_contracts set created_at=now() where target_assignment=$1",[plan.id]],
   ["update mission_calls set created_at=now() where id=$1",[planCall]],
   ["update mission_calls set provider_receipt=jsonb_build_object('observedAt',now()) where id=$1",[planCall]],
   ["update project_organization_decisions set created_at=now() where project_id=$1",[project]],
   ["update work_projects set deadline=now()-interval '1 second' where id=$1",[project]],
   ["update project_organization_authority set ceiling_microusd=ceiling_microusd+1 where project_id=$1",[project]],
  ])await rejectClock(sql,args);
  for(const [sql,args] of [
   ["update agent_missions set repository_id=$2 where id=$1",[mission.id,c.repo]],
   ["update agent_missions set team=jsonb_set(team,'{0,version}',to_jsonb((team->0->>'version')::int+1)) where id=$1",[mission.id]],
  ]){
   await db.query('savepoint paused_clock_immutable');
   try{await db.query('reset role');await assert.rejects(()=>db.query(sql,args),/Admitted SMART mission context is immutable/);}
   finally{await db.query('rollback to savepoint paused_clock_immutable');await db.query('release savepoint paused_clock_immutable');}
  }
  await rejectClock("update agent_missions set deadline=(select created_at from project_events where id=$2) where id=$1",[mission.id,pause.id]);
  await db.query('savepoint paused_clock_parent_clamp');
  try{
   await db.query('reset role');
   await db.query("update work_projects set updated_at=now()-interval '100 minutes' where id=$1",[project]);
   await db.query("update project_events set created_at=now()-interval '100 minutes' where id=$1",[pause.id]);
   await db.query("update agent_missions set deadline=now()-interval '1 minute' where id=$1",[mission.id]);
   const clamped=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
   const clampHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',project,clamped.status,manager,clamped.updated_at])).digest('hex');
   await db.query('set role service_role');await resume(actor,chat,clampHash);
   assert.equal((await one('select to_jsonb(deadline) deadline from agent_missions where id=$1',[mission.id])).deadline,expired.project.deadline,'The original owner deadline caps unused internal time');
   assert.deepEqual((await one('select to_jsonb(a) a from project_organization_authority a where project_id=$1',[project])).a,expired.authority);
   assert.equal((await one('select to_jsonb(deadline) deadline from work_projects where id=$1',[project])).deadline,expired.project.deadline);
  }finally{await db.query('rollback to savepoint paused_clock_parent_clamp');await db.query('release savepoint paused_clock_parent_clamp');}
  await db.query('savepoint paused_clock_before_expiry');
  try{
   await db.query('reset role');
   await db.query("update work_projects set updated_at=now()-interval '20 minutes' where id=$1",[project]);
   await db.query("update project_events set created_at=now()-interval '20 minutes' where id=$1",[pause.id]);
   await db.query("update agent_missions set status='running',detail=null,deadline=now()+interval '5 seconds',updated_at=now()-interval '2 hours' where id=$1",[mission.id]);
   const almostExpired=await snapshot();
   const beforeHash='management-context-preparation-v1:'+createHash('sha256').update(JSON.stringify(['management-context-preparation-v1',project,almostExpired.project.status,manager,almostExpired.project.updated_at])).digest('hex');
   await db.query('set role service_role');await resume(actor,chat,beforeHash);
   const continued=await snapshot();
   assert.equal((await one("select deadline=now()+interval '20 minutes 5 seconds' ok from agent_missions where id=$1",[mission.id])).ok,true,'Resuming just before expiry preserves the same unused pause interval');
   for(const key of ['researchJobs','contracts','admissions','calls','authority'])assert.deepEqual(continued[key],almostExpired[key]);
   assert.equal(continued.project.deadline,almostExpired.project.deadline);
   assert.equal(continued.research.calls,almostExpired.research.calls);assert.equal(continued.research.actual_tokens,almostExpired.research.actual_tokens);assert.equal(continued.research.reserved_tokens,almostExpired.research.reserved_tokens);
   assert.equal(await count(),beforeCount);
  }finally{await db.query('rollback to savepoint paused_clock_before_expiry');await db.query('release savepoint paused_clock_before_expiry');}
  await resume(actor,chat,hash);
  const restored=await snapshot();
  assert.equal(restored.research.status,'running');
  assert.equal((await one("select deadline=least($2::timestamptz,now()+interval '60 minutes') ok from agent_missions where id=$1",[mission.id,expired.project.deadline])).ok,true,'Only the unused internal interval at pause is restored');
  for(const key of ['researchJobs','contracts','admissions','calls','authority'])assert.deepEqual(restored[key],expired[key],key+' must survive paused phase expiry');
  const audit=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'recovery'='management-context-preparation'",[project])).data;
  assert.equal(audit.checkpointPauseEventId,pause.id);assert.equal(audit.previousCheckpointDeadline,expired.research.deadline);assert.equal(audit.checkpointDeadline,restored.research.deadline);
  assert.deepEqual(audit.priorCheckpoint,expired.research);
  assert.deepEqual(audit.priorCheckpointAssignments,expired.researchJobs.map(r=>r.j));
  assert.deepEqual(Object.fromEntries(Object.entries(restored.research).filter(([k])=>!['status','deadline','updated_at'].includes(k))),Object.fromEntries(Object.entries(expired.research).filter(([k])=>!['status','deadline','updated_at'].includes(k))));
 });
 const before=await snapshot();await resume();const after=await snapshot();
 const omit=(value,keys)=>Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));
 assert.deepEqual(omit(after.project,['status','detail','updated_at']),omit(before.project,['status','detail','updated_at']));
 assert.deepEqual(omit(after.manager,['status','updated_at']),omit(before.manager,['status','updated_at']));
 assert.deepEqual(omit(after.assignment,['status','available_at','updated_at']),omit(before.assignment,['status','available_at','updated_at']));
 for(const key of ['research','researchJobs','contracts','admissions','calls','authority'])assert.deepEqual(after[key],before[key],key+' must be preserved exactly');
 assert.equal(after.assignment.status,'queued');assert.equal(after.assignment.attempts,1);assert.equal(after.manager.status,'running');assert.equal(after.project.active_mission_id,manager);
 assert.equal(await count(),beforeCount);
 const audit=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'recovery'='management-context-preparation'",[project])).data;
 assert.deepEqual(audit.priorAssignment,before.assignment);assert.deepEqual(audit.priorMission,before.manager);assert.equal(audit.additionalPaidInference,0);
 await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query("delete from project_events where project_id=$1 and event='resume' and data->>'recovery'='management-context-preparation'",[project]),/append-only/);});
 await probe(async()=>{await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);assert.equal(await claim(),null);});
 const retry=await claim();assert.equal(retry.job.id,job);assert.equal(retry.mission.id,manager);assert.equal(retry.job.attempts,2);
 await probe(async()=>{
  await fail(retry.job.lease);assert.equal((await c.schedule()).blocked,blocked.blocked);assert.equal(await count(),beforeCount);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:blocked.blocked}]);
  await db.query("select control_work_project($1,$2,$3,'pause')",[project,actor,chat]);await assert.rejects(resume,rejection);
 });
 // The same authorized retry can genuinely commission the preserved child;
 // no plan is regenerated and no additional management mission is created.
 await pay(retry.job);
 const work=await one("select id from mission_assignments where mission_id=$1 and job_key='inspection'",[mission.id]);
 await c.decide({job,lease:retry.job.lease},[{action:'authorize_assignment',assignmentId:work.id,smart:{...c.contract,instruction:children[0].instruction}}]);
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 const worker=await claim();assert.equal(worker.job.id,work.id);assert.equal(worker.job.attempts,1);
 assert.deepEqual((await one('select result from mission_assignments where id=$1',[plan.id])).result,planResult);
 assert.equal(await count(),beforeCount);
 console.log('MANAGEMENT_CONTEXT_SAME_ASSIGNMENT_RESUME_NATIVE_PASS');
}
