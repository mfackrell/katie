import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './load-project-modules.mjs';

export async function assertCompletedSpecificationHandoff(db,c){
 const {project,child,one,again,againClaim,revision,candidate,session,leaseProject,install,snapshot,probe,readMission,adapter}=c;
 const passed={verdict:'pass',model:'gpt-5.3-codex',findings:['Complete synthetic specification independently accepted'],clarification:null,
  checks:['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings'].map(id=>({id,passed:true,evidence:'Complete synthetic specification satisfies '+id})),detail:'Independent review approved the completed deliverable.'};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed','completed',$4) ok",[again.id,againClaim.job.lease,passed,candidate.text])).ok,true);
 assert.equal((await readMission(child)).mission.status,'completed');
 const manager=await session(),managerId=(await one('select mission_id from mission_assignments where id=$1',[manager.job])).mission_id;
 await db.query('reset role');
 await db.query("insert into project_organization_exceptions(project_id,origin_id,owner_id,reason,detail,status) values($1,$2,$2,'objective','Historical unresolved exception remains recorded','open'),($1,$2,$2,'objective','Historical owner boundary remains recorded','owner_required')",[project,c.director.id]);
 await db.query('set role service_role');
 await probe(()=>assert.rejects(()=>db.query("select project_org_decide($1,$2,'[{\"action\":\"ready\"}]')",[manager.job,manager.lease]),/Ready-only response cannot abandon/));
 const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,{detail:overflow,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.'}]);
 await db.query('reset role');await db.query('update mission_assignments set attempts=1 where id=$1',[manager.job]);
 // Completed artifacts remain valid after their internal execution clock ends.
 // This fixture timestamp is established before the immutable baseline.
 await db.query("update agent_missions set deadline=now()-interval '1 minute' where id=$1",[child]);
 const before=await snapshot();
 await install('20261203211500_completed_specification_handoff.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Migration changes no project, approval, usage, exceptions or saved work');
 const proof=async()=>(await one('select project_org_completed_specification_handoff($1,$2) p',[project,managerId])).p;
 const expected=await proof();assert.ok(expected,'Completed paid independent specification can hand off without new inference');
 assert.equal(expected.checkpointMissionId,child);assert.equal(expected.candidateAssignmentId,revision.id);assert.equal(expected.reviewAssignmentId,again.id);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative("update work_projects set objective=objective||' changed' where id=$1",[project]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update mission_assignments set result=jsonb_set(result,'{verdict}','\"changes_requested\"') where id=$1",[again.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{checks,0,passed}','false') where id=$1",[again.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{text}',to_jsonb((result->>'text')||' ')) where id=$1",[revision.id]);
 await negative("update project_organization_assignments set contract_hash=repeat('0',64) where assignment_id=$1",[again.id]);
 await negative("update mission_calls set provider_receipt=null where job_id=$1",[again.id]);
 await negative("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,usage,total_tokens}','999999') where job_id=$1",[again.id]);
 await negative("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,model}','\"different-model\"') where job_id=$1",[again.id]);
 await negative("update mission_calls set status='uncertain' where job_id=$1",[again.id]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[again.id]);
 await db.query('reset role');await db.query('set role authenticated');await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');
 const hash=(await one("select 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',id,status,active_mission_id,updated_at)),'UTF8')),'hex') h from work_projects where id=$1",[project])).h;
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,randomUUID(),c.chat,hash]),/no rows|scope|owner|unavailable/i));
 await db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,c.actor,c.chat,hash]);
 const receipt=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'assignmentId'=$2",[project,manager.job])).data;
 assert.deepEqual(receipt.completedSpecificationHandoff,expected);assert.equal(receipt.attemptsPreserved,1);
 const claim=(await one('select claim_mission_work() c')).c;assert.equal(claim.job.id,manager.job);assert.equal(claim.job.attempts,2);
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[manager.job,claim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic completed specification handoff cannot purchase/));
 const rpc=async(name,args)=>name==='project_org_completed_specification_handoff'?(await one('select project_org_completed_specification_handoff($1,$2) value',[args.p_project,args.p_manager])).value:c.rpc(name,args);
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission,rpc}});
 await load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{throw Error('Completed phase handoff must not purchase inference');});
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,child);
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[manager.job])).n,0);
 assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null,'Existing scheduler proceeds directly to completed child');
 const plan=load('@/lib/projects/contract').validateProjectPlan(JSON.parse(candidate.text));
 assert.equal((await one("select finish_work_project($1,$2,'spec',$3) ok",[project,await leaseProject(),{spec:plan,baseline:'a'.repeat(40),detail:'Specification independently reviewed. Awaiting approval of the exact coding scope.'}])).ok,true);
 const after=await snapshot(),p=after.work_projects.find(p=>p.id===project);
 assert.equal(p.status,'awaiting_approval');assert.equal(p.approved_hash,null);assert.ok(p.approval_hash);assert.equal(p.cycles,0);
 assert.deepEqual(after.agent_missions.find(m=>m.id===child),before.agent_missions.find(m=>m.id===child),'Completed child result, calls, deadline and counters unchanged');
 for(const table of ['mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_exceptions'])assert.deepEqual(after[table],before[table],table+' unchanged by phase handoff');
 for(const j of before.mission_assignments.filter(j=>j.mission_id===child))assert.deepEqual(after.mission_assignments.find(a=>a.id===j.id),j,'All completed source jobs, rejected prior review and accepted final review unchanged');
 assert.equal(await proof(),null,'Handoff cannot repeat after exact scope approval is prepared');
 console.log('COMPLETED_SPECIFICATION_HANDOFF_PASS: paid six-check re-review; expired completed child; same authenticated zero-call manager retry; existing ready and scheduler; exact scope approval remains pending; all exceptions, source history, receipts and authority unchanged');
 await (await import('./assert-initial-development-scope.mjs')).assertInitialDevelopmentScope(db,c);
}
