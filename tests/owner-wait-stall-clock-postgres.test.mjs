import test from 'node:test';
import assert from 'node:assert/strict';
import {startCluster,installFixture,applyMigration,migrations,one,scalar,id,hex,functionAccess,installedCode,asRole,seedProject,seedNativeMission,offerProposal,decideProposal,lease}
 from './helpers/controller-hygiene-postgres.mjs';

// Waiting for the owner to decide a saved lifecycle proposal is neither
// claimable work nor execution inactivity; settled native calls are progress;
// everything else about the stall watchdog blocks exactly as before.
test('an owner wait never stalls, live native execution is progress, and silent execution still blocks',{timeout:170000},async()=>{
 const cluster=await startCluster('katie-owner-wait-stall-');
 try{
  const db=await cluster.connect();
  await installFixture(db);
  const project=projectId=>one(db,'select status,detail,progress_signature,progress_since,lease,impediment from work_projects where id=$1',[projectId]);
  const finish=async(projectId,detail='Delegated work is progressing.',action='wait')=>{
   const held=await lease(db,projectId);
   return asRole(db,'service_role',()=>scalar(db,'select finish_work_project($1,$2,$3,$4)',[projectId,held,action,{detail}]));
  };
  const idleFor=(projectId,seconds)=>db.query('update work_projects set progress_since=now()-make_interval(secs=>$2) where id=$1',[projectId,seconds]);
  const hours=n=>n*3600;
  const claim=async()=>(await scalar(db,'select claim_work_project()'))?.id??null;
  const only=ids=>db.query("update work_projects set status=case when id=any($1::uuid[]) then 'running' else 'paused' end,lease=null,lease_until=null where status in ('running','paused')",[ids]);
  const waiting=projectId=>scalar(db,'select project_waiting_on_owner($1)',[projectId]);
  const pending=projectId=>scalar(db,'select project_org_native_owner_proposal_pending($1)',[projectId]);
  const stallDetail=/^No new completed artifact or external execution transition for 02:00:00 in development\. Work is blocked; saved results and charges are retained\.$/;

  // A stopped native run whose owner proposal satisfies every clause of the
  // predecessor predicate while the approval that paid for the run is live.
  const legacy=await seedProject(db),legacyRun=await seedNativeMission(db,legacy,{approvalWindowSeconds:3600});
  const legacyOffer=await offerProposal(db,legacy,legacyRun.task);
  const limits={cumulativeTokens:265000,developmentTokens:205000,developmentCalls:12,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'3710000'};
  const binding={projectId:legacy.project,taskId:legacyRun.task,scopeHash:legacy.scope},checkpointSha=hex('b',40);
  await db.query(`update project_organization_authority x set objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex')
   from work_projects p where p.id=x.project_id and p.id=$1`,[legacy.project]);
  await db.query('update benchmark_native_spending_approvals set developer_authority=$2 where id=$1',[legacyRun.approval,{binding:{scopeHash:legacy.scope},limits}]);
  await db.query(`update benchmark_lifecycle_proposals o set checkpoint=$2,
    proposal=$3::jsonb||jsonb_build_object('current',$4::jsonb||jsonb_build_object('expiresAt',(
     select floor(extract(epoch from least(a.deadline,p.deadline,g.deadline))*1000)::bigint
     from benchmark_native_spending_approvals a join work_projects p on p.id=a.project_id join benchmark_execution_grants g on g.developer_approval_id=a.id
     where a.id=$5)))
   where o.id=$1`,
   [legacyOffer,{kind:'native-unverified-wip',authorityKind:'ordinary-developer',verification:'unverified',...binding,approvalId:legacyRun.approval,grantId:legacyRun.grant,approvedScopeHash:legacy.scope,runId:'4100200300',checkpointSha},
    {version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',binding,checkpointSha},limits,legacyRun.approval]);
  await only([legacy.project]);
  assert.equal(await pending(legacy.project),true,'The predecessor recognizes the wait while the earlier approval window is live');
  assert.equal(await claim(),null);
  // Before the correction the wait is forgotten as soon as that earlier window ends, although the proposal is still on offer.
  await db.query("update benchmark_native_spending_approvals set deadline=now()-interval '1 minute' where id=$1",[legacyRun.approval]);
  assert.equal(await pending(legacy.project),false);
  assert.equal(await claim(),legacy.project,'Before the correction the project is claimed again while its owner is still being asked');
  assert.equal(await finish(legacy.project,'Native development is awaiting the owner decision on its saved lifecycle proposal.'),true);
  await idleFor(legacy.project,hours(3));
  assert.equal(await finish(legacy.project,'Native development is awaiting the owner decision on its saved lifecycle proposal.'),true);
  assert.equal((await project(legacy.project)).status,'blocked','Before the correction waiting for the owner is counted as a stall');
  assert.match((await project(legacy.project)).detail,stallDetail);

  // Before the correction the initial owner wait is exempt only when the caller uses one exact sentence.
  const initial=async(authority=false)=>{
   const p=await seedProject(db,{phase:'research',approved:false,authority});
   return p.project;
  };
  const worded=await initial();
  assert.equal(await finish(worded,'Project financial authority is required before management inference'),true);
  assert.equal((await project(worded)).progress_since,null);
  const reworded=await initial();
  assert.equal(await finish(reworded,'The owner has not yet authorized project finances.'),true);
  await idleFor(reworded,46*60);
  assert.equal(await finish(reworded,'The owner has not yet authorized project finances.'),true);
  assert.equal((await project(reworded)).status,'blocked','Before the correction the same wait under other words is a stall');

  // A project without native calls: its saved progress signature must survive the migration unchanged.
  const ordinary=await seedProject(db),ordinaryMission=id();
  await db.query("insert into agent_missions(id,project_id,status,project_kind) values($1,$2,'running','development')",[ordinaryMission,ordinary.project]);
  await db.query("insert into mission_assignments(id,mission_id,role,status,result) values($1,$2,'compose','completed',$3)",[id(),ordinaryMission,{output:'Composed.'}]);
  await db.query('update work_projects set active_mission_id=$2 where id=$1',[ordinary.project,ordinaryMission]);
  assert.equal(await finish(ordinary.project),true);
  const ordinaryBefore=await project(ordinary.project);
  assert.ok(ordinaryBefore.progress_signature&&ordinaryBefore.progress_since);

  const access={};
  for(const signature of ['claim_work_project()','finish_work_project(uuid,uuid,text,jsonb)','project_org_native_owner_proposal_pending(uuid)'])access[signature]=await functionAccess(db,signature);
  await applyMigration(db,migrations.supersession);
  await applyMigration(db,migrations.stallClock);
  for(const [signature,before] of Object.entries(access))assert.deepEqual(await functionAccess(db,signature),before,signature+' keeps its rights, configuration and access');
  // The migration runner may apply a file twice: the second application must succeed and change nothing.
  const installed=await installedCode(db);
  await applyMigration(db,migrations.stallClock);
  assert.deepEqual(await installedCode(db),installed,'Applying the migration again changes nothing');
  assert.equal(await finish(ordinary.project),true);
  assert.deepEqual([(await project(ordinary.project)).progress_signature,(await project(ordinary.project)).progress_since],[ordinaryBefore.progress_signature,ordinaryBefore.progress_since],
   'Installing the correction restarts no clock of a project without native execution');

  // The same stopped run, its earlier window long over: the project now waits for its owner.
  await db.query("update work_projects set status='running',impediment=null,progress_signature=null,progress_since=null where id=$1",[legacy.project]);
  await only([legacy.project]);
  assert.equal(await waiting(legacy.project),true);
  assert.equal(await pending(legacy.project),true,'The scheduler wait is the same predicate');
  assert.equal(await claim(),null,'A project that waits for its owner is not claimed');
  for(let i=0;i<3;i++){
   assert.equal(await finish(legacy.project,'Polling while the owner decides.'),true);
   const saved=await project(legacy.project);
   assert.deepEqual([saved.status,saved.progress_signature,saved.progress_since,saved.lease],['running',null,null,null],'The owner wait suspends the inactivity clock');
  }
  assert.equal(await scalar(db,"select count(*)::int from project_events where project_id=$1 and event='wait' and data->>'detail'='Polling while the owner decides.'",[legacy.project]),3);

  // What the predicate means. Each case is one stopped native run.
  const stopped=async(options={})=>{
   const p=await seedProject(db),run=await seedNativeMission(db,p,options);
   return {...p,...run};
  };
  // Nothing but the blocked task and its newest proposal matters: no grant, no live window, no proposal internals.
  const bare=await stopped();
  await db.query('delete from benchmark_execution_grants where id=$1',[bare.grant]);
  await offerProposal(db,bare,bare.task);
  assert.equal(await waiting(bare.project),true);
  for(const decision of ['approved','rejected']){
   const decided=await stopped();
   await decideProposal(db,decided,await offerProposal(db,decided,decided.task),decision);
   assert.equal(await waiting(decided.project),false,'A '+decision+' proposal is no longer a wait');
  }
  const expiredNewest=await stopped();
  await offerProposal(db,expiredNewest,expiredNewest.task,{createdSecondsAgo:7200});
  await offerProposal(db,expiredNewest,expiredNewest.task,{createdSecondsAgo:3600,expiresInSeconds:-60});
  assert.equal(await waiting(expiredNewest.project),false,'An expired newest proposal cannot revive an older offer');
  const rejectedNewest=await stopped();
  await offerProposal(db,rejectedNewest,rejectedNewest.task,{createdSecondsAgo:7200});
  await decideProposal(db,rejectedNewest,await offerProposal(db,rejectedNewest,rejectedNewest.task,{createdSecondsAgo:3600}),'rejected');
  assert.equal(await waiting(rejectedNewest.project),false,'A rejected newest proposal cannot revive an older offer');
  const refreshed=await stopped();
  await decideProposal(db,refreshed,await offerProposal(db,refreshed,refreshed.task,{createdSecondsAgo:7200}),'rejected',3600);
  await offerProposal(db,refreshed,refreshed.task,{createdSecondsAgo:600});
  assert.equal(await waiting(refreshed.project),true,'Only the newest proposal counts');
  for(const taskStatus of ['dispatching','running','completed']){
   const moved=await stopped({taskStatus});
   await offerProposal(db,moved,moved.task);
   assert.equal(await waiting(moved.project),false,'A '+taskStatus+' task is not waiting for its owner');
  }
  const otherTask=await stopped();
  await offerProposal(db,otherTask,id());
  assert.equal(await waiting(otherTask.project),false,'A proposal for another task is not this task\'s wait');
  const future=await stopped();
  await offerProposal(db,future,future.task,{createdSecondsAgo:-600});
  assert.equal(await waiting(future.project),false);
  const elsewhere=await stopped();
  await offerProposal(db,elsewhere,elsewhere.task);
  await db.query('update work_projects set active_mission_id=null where id=$1',[elsewhere.project]);
  assert.equal(await waiting(elsewhere.project),false,'Only the active mission\'s native task counts');
  const otherRole=await stopped();
  await offerProposal(db,otherRole,otherRole.task);
  await db.query("update mission_assignments set role='compose' where id=$1",[otherRole.task]);
  assert.equal(await waiting(otherRole.project),false);
  const otherKind=await stopped();
  await offerProposal(db,otherKind,otherKind.task);
  await db.query("update agent_missions set project_kind='assessment' where id=$1",[otherKind.mission]);
  assert.equal(await waiting(otherKind.project),false);
  assert.equal(await waiting(id()),false);
  assert.equal(await waiting(null),false);

  // Claiming skips exactly the waiting project.
  const workable=await seedProject(db);
  await only([legacy.project,bare.project,workable.project]);
  assert.equal(await claim(),workable.project);
  assert.equal(await claim(),null,'The waiting projects stay unclaimed');
  assert.equal((await project(bare.project)).lease,null);

  // An explicit block is still a block while the owner is asked.
  assert.equal(await finish(bare.project,'The controller found a terminal defect.','block'),true);
  const explicit=await project(bare.project);
  assert.deepEqual([explicit.status,explicit.detail,explicit.impediment?.impediment],['blocked','The controller found a terminal defect.','The controller found a terminal defect.']);
  assert.ok(explicit.progress_since,'Only a wait is exempt from the watchdog bookkeeping');
  assert.equal(await scalar(db,'select count(*)::int from fixture_published where project_id=$1',[bare.project]),1);

  // When the wait ends, the clock restarts there: a stall needs a full window after the wait.
  for(const ending of ['decision','expiry']){
   const p=await stopped();
   const offered=await offerProposal(db,p,p.task,{createdSecondsAgo:hours(30)});
   assert.equal(await finish(p.project),true);
   assert.equal((await project(p.project)).progress_since,null);
   const endWait=seconds=>ending==='decision'
    ?db.query(`insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision,created_at) values($1,$2,'rejected',now()-make_interval(secs=>$3))
       on conflict(proposal_id) do update set created_at=excluded.created_at`,[offered,p.owner,seconds])
    :db.query('update benchmark_lifecycle_proposals set expires_at=now()-make_interval(secs=>$2) where id=$1',[offered,seconds]);
   await endWait(600);
   assert.equal(await waiting(p.project),false);
   const ended=await scalar(db,'select extract(epoch from now()-project_owner_wait_ended_at($1))::float8',[p.project]);
   assert.ok(ended>=600&&ended<660,'The wait ended ten minutes ago by '+ending);
   await only([p.project]);
   assert.equal(await claim(),p.project,'After the wait the project is worked again');
   assert.equal(await finish(p.project),true);
   assert.ok((await project(p.project)).progress_since,'The inactivity clock runs again');
   await idleFor(p.project,hours(3));
   assert.equal(await finish(p.project),true);
   assert.equal((await project(p.project)).status,'running','Time spent waiting for the owner is not inactivity');
   await endWait(hours(3));
   assert.equal(await finish(p.project),true);
   const blocked=await project(p.project);
   assert.equal(blocked.status,'blocked','A full window without progress after the wait still blocks');
   assert.match(blocked.detail,stallDetail);
   assert.equal(blocked.impediment.kind,'blocked');
   assert.equal(await scalar(db,'select count(*)::int from fixture_published where project_id=$1',[p.project]),1,'The blocker is published as before');
  }
  // A proposal that has not expired yet has not ended any wait.
  assert.equal(await scalar(db,'select project_owner_wait_ended_at($1)',[legacy.project]),null);

  // Live native execution: every settled call admitted under the task's grant is progress.
  const live=await stopped({missionStatus:'running',taskStatus:'running',assignmentStatus:'waiting_external',approvalWindowSeconds:3600,receipt:null});
  const call=async(run,state,grant=run.grant)=>{
   const callId=await scalar(db,'insert into mission_calls(job_id,lease) values($1,$2) returning id',[run.task,grant]);
   await db.query('insert into benchmark_budget_calls(account_id,legacy_mission_call_id,state) values($1,$2,$3)',[run.account,callId,state]);
  };
  const progress=missionId=>scalar(db,'select project_native_progress($1)',[missionId]);
  assert.deepEqual(await progress(live.mission),{},'No native call yet: nothing is added to the signature');
  assert.deepEqual(await progress(null),{});
  await call(live,'settled');await call(live,'settled');
  assert.deepEqual(await progress(live.mission),{nativeSettledCalls:[[live.task,2]]});
  assert.equal(await finish(live.project),true);
  for(let round=0;round<3;round++){
   await idleFor(live.project,hours(3));
   await call(live,'settled');
   assert.equal(await finish(live.project),true);
   const saved=await project(live.project);
   assert.equal(saved.status,'running','A long but active native run is never blocked');
   assert.ok(Date.now()-new Date(saved.progress_since).getTime()<120000,'A settled call restarts the inactivity clock');
  }
  assert.deepEqual(await progress(live.mission),{nativeSettledCalls:[[live.task,5]]});
  // Reservations, calls outside the task's grants and another task's grant are not this task's progress.
  const bystander=await stopped({missionStatus:'running',taskStatus:'running',assignmentStatus:'waiting_external',approvalWindowSeconds:3600,receipt:null});
  await idleFor(live.project,hours(3));
  await call(live,'reserved');
  await call(live,'settled',id());
  await call(live,'settled',bystander.grant);
  assert.deepEqual(await progress(live.mission),{nativeSettledCalls:[[live.task,5]]});
  assert.equal(await finish(live.project),true);
  assert.equal((await project(live.project)).status,'blocked','A run without a settled call for the whole window is still blocked');
  assert.match((await project(live.project)).detail,stallDetail);

  // A checkpoint the server recorded is progress too, once the evidence store exists.
  const checkpointed=await stopped({missionStatus:'running',taskStatus:'running',assignmentStatus:'waiting_external',approvalWindowSeconds:3600,receipt:null});
  await db.query('create table developer_checkpoint_evidence(id uuid primary key default gen_random_uuid(),task_id uuid not null,status text not null,checkpoint_sha text)');
  assert.deepEqual(await progress(checkpointed.mission),{});
  assert.equal(await finish(checkpointed.project),true);
  await idleFor(checkpointed.project,hours(3));
  await db.query("insert into developer_checkpoint_evidence(task_id,status,checkpoint_sha) values($1,'stored',$2)",[checkpointed.task,hex('c',40)]);
  assert.deepEqual(await progress(checkpointed.mission),{nativeCheckpoints:[[checkpointed.task,1]]});
  assert.equal(await finish(checkpointed.project),true);
  assert.equal((await project(checkpointed.project)).status,'running');
  await idleFor(checkpointed.project,hours(3));
  await db.query("insert into developer_checkpoint_evidence(task_id,status,checkpoint_sha) values($1,'unavailable',null)",[checkpointed.task]);
  assert.deepEqual(await progress(checkpointed.mission),{nativeCheckpoints:[[checkpointed.task,1]]},'A note without a checkpoint is not progress');
  assert.equal(await finish(checkpointed.project),true);
  assert.equal((await project(checkpointed.project)).status,'blocked');
  // An evidence store of another shape is ignored instead of breaking the watchdog.
  await db.query('drop table developer_checkpoint_evidence');
  await db.query('create table developer_checkpoint_evidence(task_id text not null,checkpoint_sha text)');
  await db.query('insert into developer_checkpoint_evidence values($1,$2)',[live.task,hex('c',40)]);
  assert.deepEqual(await progress(live.mission),{nativeSettledCalls:[[live.task,5]]});

  // The initial owner wait no longer depends on the caller's wording, and ends with the authorization.
  const unauthorized=await initial();
  for(const detail of ['The owner has not yet authorized project finances.','Project financial authority is required before management inference']){
   assert.equal(await finish(unauthorized,detail),true);
   const saved=await project(unauthorized);
   assert.deepEqual([saved.status,saved.progress_signature,saved.progress_since],['running',null,null]);
  }
  const authorized=await initial(true);
  assert.equal(await finish(authorized,'Delegated organization management is progressing.'),true);
  assert.ok((await project(authorized)).progress_since,'With financial authority the inactivity clock runs');
  await idleFor(authorized,44*60);
  assert.equal(await finish(authorized,'Delegated organization management is progressing.'),true);
  assert.equal((await project(authorized)).status,'running');
  await idleFor(authorized,46*60);
  assert.equal(await finish(authorized,'Delegated organization management is progressing.'),true);
  assert.equal((await project(authorized)).status,'blocked','Authorized inactivity still stops after the unchanged window');
  assert.match((await project(authorized)).detail,/for 00:45:00 in research/);

  // The lease and deadline gate stays authoritative.
  const gated=await stopped();
  await offerProposal(db,gated,gated.task);
  await lease(db,gated.project);
  assert.equal(await asRole(db,'service_role',()=>scalar(db,"select finish_work_project($1,$2,'wait','{}')",[gated.project,id()])),false);
  await db.query("update work_projects set deadline=now()-interval '1 second' where id=$1",[gated.project]);
  assert.equal(await finish(gated.project),false);

  // Access: the service may read the predicates; the public API roles may not.
  for(const signature of ['project_waiting_on_owner(uuid)','project_owner_wait_ended_at(uuid)','project_native_progress(uuid)']){
   assert.deepEqual(await one(db,`select has_function_privilege('service_role',$1,'execute') service,has_function_privilege('anon',$1,'execute') anon,
    has_function_privilege('authenticated',$1,'execute') authenticated,(select prosecdef from pg_proc where oid=$1::regprocedure) definer`,[signature]),
    {service:true,anon:false,authenticated:false,definer:true},signature);
  }
  assert.equal(await asRole(db,'service_role',()=>waiting(legacy.project)),true);
  await assert.rejects(asRole(db,'authenticated',()=>waiting(legacy.project)),{code:'42501'});
  await assert.rejects(asRole(db,'service_role',()=>pending(legacy.project)),{code:'42501'},'The scheduler wait keeps its private access');

  // The migration fails closed when a function it patches is not the one it was written against.
  for(const [database,drift,refusal] of [
   ['drifted_claim',"replace(pg_get_functiondef('claim_work_project()'::regprocedure),'native-unverified-wip','native-verified-wip')",/Project claim owner-proposal exclusion changed/],
   ['drifted_exemption',"replace(pg_get_functiondef('finish_work_project(uuid,uuid,text,jsonb)'::regprocedure),'before management inference','before any management inference')",/Stall watchdog owner-wait exemption changed/],
   ['drifted_signature_start',"replace(pg_get_functiondef('finish_work_project(uuid,uuid,text,jsonb)'::regprocedure),'select md5(jsonb_build_object(''phase'',p.phase,','select md5(jsonb_build_object(''phase'', p.phase,')",/Stall watchdog signature start changed/],
   ['drifted_signature_end',"replace(pg_get_functiondef('finish_work_project(uuid,uuid,text,jsonb)'::regprocedure),')::text) into signature;',') ::text) into signature;')",/Stall watchdog signature end changed/],
   ['drifted_inactivity',"replace(pg_get_functiondef('finish_work_project(uuid,uuid,text,jsonb)'::regprocedure),'and greatest(p.progress_since,','and greatest(p.progress_since ,')",/Stall watchdog inactivity test changed/]]){
   await db.query('create database '+database);
   const drifted=await cluster.connect(database);
   await installFixture(drifted);
   await drifted.query(`do $$begin execute ${drift};end$$`);
   const untouched=await installedCode(drifted);
   await assert.rejects(applyMigration(drifted,migrations.stallClock),refusal);
   await drifted.query('rollback');
   assert.equal(await scalar(drifted,"select to_regprocedure('project_waiting_on_owner(uuid)') is null"),true,'A refused migration installs nothing');
   assert.deepEqual(await installedCode(drifted),untouched,'A refused migration changes nothing');
  }
 }finally{
  await cluster.stop();
 }
});
