import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {modules} from './load-project-modules.mjs';

export async function assertDeterministicSpecificationCommissioning(db,c){
 const {project,one,child,compose,review,raw,hash,originalJob,failedManager,failedManagerMission,snapshot,nodeAuthority,stable,probe,install,leaseProject,session,decide,director,coder}=c;
 await db.query('reset role');
 await db.query("update model_registry set reasoning_tier='high',capability_status='verified',capability_verified_at=now(),is_active=true,routing_eligibility='verified' where provider_name='openai' and model_id='gpt-5.3-codex'");
 await db.query('set role service_role');
 for(const [reserved,actual,operation] of [[7332,5357,'routing'],[4172,2058,'routing'],[30991,28598,'execution']]){
  const id=randomUUID(),reserve=operation==='routing'?'reserve_mission_routing_call':'reserve_mission_call';
  assert.equal((await one('select '+reserve+'($1,$2,$3,$4,$5) ok',[failedManager.job,failedManager.lease,id,'openai:gpt-5.3-codex',reserved])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,actual]);
  await db.query('select finish_mission_call($1,$2,$3)',[id,actual,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:actual}}]);
 }
 const detail='SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';
 const failure={detail,managementCommandRejection:{code:'smart_contract_capacity',action:'authorize_assignment',reason:detail,targets:[],position:1,proposalHash:'8b5665afe69d71bf88ba5d8d96db177455920e515181f82e85414c881d4cc2d5',priorAppointments:0}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[failedManager.job,failedManager.lease,failure])).ok,true);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await db.query('reset role');
 await db.query('update mission_assignments set attempts=1 where id=$1',[failedManager.job]);
 // This harness uses one transaction, so now() cannot express production's
 // separate cron commits. Seed their observed chronology before the snapshot.
 await db.query("update project_events set created_at=clock_timestamp() where project_id=$1 and event='block' and data->>'detail'='Project management cannot achieve its objective within bounded retry authority'",[project]);
 await db.query("update work_projects set updated_at=(select max(created_at) from project_events where project_id=$1 and event='block') where id=$1",[project]);
 await db.query("update agent_missions set created_at=(select updated_at from work_projects where id=$1)-interval '2 milliseconds',updated_at=(select updated_at from work_projects where id=$1)-interval '1 millisecond' where id=$2",[project,failedManagerMission.id]);
 await db.query("update mission_assignments set created_at=m.created_at,updated_at=m.updated_at from agent_missions m where mission_assignments.mission_id=m.id and m.id=$1",[failedManagerMission.id]);
 const before=await snapshot();
 const permissions=async()=>(await db.query("select oid::regprocedure::text name,prosecdef,proacl::text acl,proconfig from pg_proc where oid=any($1::regprocedure[]) order by name",[['recover_game_specification_checkpoint(uuid)','project_org_schedule_hierarchy(uuid,uuid)','project_org_call_guard()']])).rows;
 const permissionBefore=await permissions();
 const admission=async()=>(await db.query("select oid::regprocedure::text name,prosrc,prosecdef,proacl::text acl from pg_proc where proname in('project_smart_contract','project_smart_admit','reserve_mission_call') order by name")).rows;
 const admissionBefore=await admission();
 const recover=async()=>(await one('select recover_game_specification_checkpoint($1) ok',[project])).ok;
 await db.query('set role service_role');assert.equal(await recover(),false,'Previous code cannot resume this rejected commissioned child');
 await db.query('reset role');await install('20261203182000_deterministic_specification_commissioning.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Migration changes no project history or authority');
 assert.deepEqual(await permissions(),permissionBefore,'Native privileges and execution security remain unchanged');
 assert.deepEqual(await admission(),admissionBefore,'SMART and monetary admission remain byte-for-byte unchanged');
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await recover(),false,sql);});
 await negative("update work_projects set objective=objective||' Changed' where id=$1",[project]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative('update work_projects set token_allowance=token_allowance-1 where id=$1',[project]);
 await negative("update agent_missions set deadline=now()-interval '1 second' where id=$1",[child]);
 await negative('update mission_assignments set attempts=1 where id=$1',[compose.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{sourceCandidateHash}',to_jsonb(repeat('0',64))) where id=$1",[compose.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{rejectedSpecification}',to_jsonb($2::text)) where id=$1",[originalJob.id,raw+' ']);
 await negative("update mission_assignments set result=result-'managementCommandRejection' where id=$1",[failedManager.job]);
 await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query("update mission_assignments set payload='{}' where id=$1",[failedManager.job]),/Management agents cannot execute technical assignments/);});
 await negative('update mission_calls set actual_tokens=null where job_id=$1',[failedManager.job]);
 await negative('update mission_calls set provider_receipt=null where id=$1',[c.sourceCall]);
 await negative("update mission_calls set status='uncertain' where job_id=$1",[failedManager.job]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[coder.id]);
 await negative('update project_organization_nodes set decision_needed=false where id=$1',[director.id]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[c.reviewer.id]);
 await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
 assert.deepEqual(await snapshot(),before,'Denied continuation changes no evidence, counters or authority');
 assert.equal(await recover(),true,'Resume the existing retained child after its paid commissioning estimate failed');
 const after=await snapshot();
 for(const table of ['agent_missions','mission_assignments','project_runs','mission_calls','project_worker_contracts','project_worker_admissions','project_organization_exceptions','project_organization_authority'])assert.deepEqual(after[table],before[table],table+' unchanged');
 assert.deepEqual(after.project_organization_nodes,before.project_organization_nodes,'All organization nodes exactly unchanged');
 assert.deepEqual(stable(after.work_projects.find(p=>p.id===project)),stable(before.work_projects.find(p=>p.id===project)));
 assert.equal(after.work_projects.find(p=>p.id===project).active_mission_id,child);
 assert.equal(after.work_projects.find(p=>p.id===project).status,'running');
 const receipt=after.project_events.find(e=>e.event==='resume'&&e.data.recovery==='deterministic-specification-commissioning');
 assert.equal(receipt.data.assignmentId,compose.id);assert.equal(receipt.data.sourceAssignmentId,failedManager.job);
 assert.equal(receipt.data.providerCallsDispatched,0);assert.equal(receipt.data.checkpointMissionId,child);
 assert.equal(receipt.data.sourceResultHash,createHash('sha256').update((await one('select project_canonical($1::jsonb) text',[failure])).text).digest('hex'));
 for(const sql of ['delete from project_events where id=$1',"update project_events set data='{}' where id=$1"])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[receipt.id]),/immutable|append-only/);});
 await probe(async()=>{await db.query('reset role');await db.query("update work_projects set status='blocked',active_mission_id=$2,detail=$3,updated_at=$4 where id=$1",[project,failedManagerMission.id,before.work_projects.find(p=>p.id===project).detail,before.work_projects.find(p=>p.id===project).updated_at]);await db.query('set role service_role');assert.equal(await recover(),false,'One continuation per existing child');});
 const manager=await session();
 const managerJob=await one('select * from mission_assignments where id=$1',[manager.job]);
 const managerMission=await one('select * from agent_missions where id=$1',[managerJob.mission_id]);
 assert.notEqual(manager.job,failedManager.job);assert.notEqual(managerMission.id,failedManagerMission.id);
 assert.deepEqual(managerJob.payload.deterministicSpecificationCommissioning,{assignmentId:compose.id,checkpointMissionId:child});
 assert.equal(managerMission.project_evidence.previousMissionId,child);
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(async()=>{
  await assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[manager.job,manager.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic specification commissioning cannot purchase inference/);
 });
 await probe(async()=>{await db.query('reset role');await db.query("update mission_assignments set payload=payload-'deterministicSpecificationCommissioning' where id=$1",[manager.job]);await db.query('set role service_role');await assert.rejects(()=>db.query('select reserve_mission_call($1,$2,$3,$4,100)',[manager.job,manager.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic specification commissioning cannot purchase inference/);});
 const saved=await one('select * from agent_missions where id=$1',[child]);
 const jobs=(await db.query('select * from mission_assignments where mission_id=$1',[child])).rows;
 const original=(await one('select to_jsonb(c) c from project_worker_contracts c where target_assignment=$1',[originalJob.id])).c;
 const projectRow=await one('select * from work_projects where id=$1',[project]);
 const load=modules({'@/lib/data/supabase/admin':{}});
 const request=load('@/lib/missions/specification-repair-request').retainedSpecificationRepairRequest({mission:saved,job:compose},jobs);
 assert.ok(request);assert.equal(JSON.parse(request.input).rejectedDraft.status,'REJECTED, not approved evidence');
 const countRequest=load('@/lib/missions/specification-repair-request').retainedSpecificationCountRequest(request,'gpt-5.3-codex');
 // The provider count endpoint is stubbed in this offline native fixture. The
 // hash binds its explicit test result to the real shared execution request.
 const counted={provider:'openai',model:'gpt-5.3-codex',inputTokens:12345,requestHash:createHash('sha256').update(JSON.stringify(countRequest)).digest('hex'),checkedAt:new Date().toISOString()};
 const smart=load('@/lib/missions/specification-repair-request').retainedSpecificationSmart({request,sourceContract:original,job:compose,principal:director,worker:{...coder,agentVersion:saved.team.find(a=>a.id===coder.agent_id).version},missionDeadline:saved.deadline,projectDeadline:projectRow.deadline,counted,routingTokens:5174,contextLimit:48000,now:Date.now()});
 assert.ok(JSON.stringify(smart).length+smart.inventory.reduce((n,i)=>n+i.contextChars,0)<48000,'Actual shared request inventory fits unchanged native context bound');
 for(const key of ['objective','deliverable','parentObjective','capability','acceptance','paths','tokens','maxAssignments'])assert.deepEqual(smart[key],original.contract[key],key+' retained from approved source SMART');
 await decide(manager,[{action:'authorize_assignment',assignmentId:compose.id,smart}]);
 assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null);
 const claimed=(await one('select claim_mission_work() c')).c;
 assert.equal(claimed.job.id,compose.id);assert.equal(claimed.job.result.rejectedSpecification,raw);assert.equal(claimed.job.result.sourceCandidateHash,hash);
 const historyAfter=await snapshot();
 for(const table of ['agent_missions','mission_assignments','mission_calls','project_worker_contracts','project_worker_admissions'])for(const row of before[table]){
  if(table==='agent_missions'&&row.id===child||table==='mission_assignments'&&row.id===compose.id)continue;
  assert.deepEqual(historyAfter[table].find(x=>(x.id??x.assignment_id)===(row.id??row.assignment_id)),row,table+' historical source unchanged after actual commissioning');
 }
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[manager.job])).n,0,'No management inference purchased');
 const sourceAfter=(await one('select to_jsonb(c) c from project_worker_contracts c where id=$1',[original.id])).c;assert.deepEqual(sourceAfter,original,'Spent source SMART unchanged');
 assert.equal((await one('select * from mission_assignments where id=$1',[review.id])).status,'queued','Fresh independent review remains mandatory');
 const routingCall=randomUUID();
 assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,5174) ok',[compose.id,claimed.job.lease,routingCall,'openai:gpt-5.3-codex'])).ok,true);
 await db.query('select finish_mission_call($1,3047)',[routingCall]);
 const executionCall=randomUUID();
 assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[compose.id,claimed.job.lease,executionCall,'openai:gpt-5.3-codex',counted.inputTokens+256+6000])).ok,true,'Actual measured worker request admitted natively');
 if(process.env.KATIE_TEST_MANAGED_SPECIFICATION_REVIEW==='1')await (await import('./assert-managed-specification-review.mjs')).assertManagedSpecificationReview(db,{...c,claimed,routingCall,executionCall});
 console.log('DETERMINISTIC_SPECIFICATION_COMMISSIONING_PASS: paid failure preserved; same child; immutable one-use continuation; native no-inference guard; real request and SMART admitted; fresh independent review retained');
}
