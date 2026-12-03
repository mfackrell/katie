import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './load-project-modules.mjs';

export async function assertInitialDevelopmentScope(db,c){
 const {project,one,session,leaseProject,install,snapshot,probe,readMission,adapter}=c;
 const p=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 await db.query("select control_work_project($1,$2,$3,'approve',p_hash=>$4)",[project,c.actor,c.chat,p.approval_hash]);
 const manager=await session(),managerId=(await one('select mission_id from mission_assignments where id=$1',[manager.job])).mission_id;
 const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,{detail:overflow,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.'}]);
 await db.query('reset role');await db.query('update mission_assignments set attempts=1 where id=$1',[manager.job]);await db.query('set role service_role');
 const hash=(await one("select 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',id,status,active_mission_id,updated_at)),'UTF8')),'hex') h from work_projects where id=$1",[project])).h;
 const financial=(await one("select data from project_events e join project_organization_authority a on a.project_id=e.project_id and a.created_at=e.created_at where e.project_id=$1 and e.event='organization_financial_authority'",[project])).data;
 assert.equal(financial.terms.repository,null,'Observed original authority retains null display name');
 assert.equal(p.repository_full_name,'mfackrell/katie','Reviewed scope resolves same connected repository name');
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,c.actor,c.chat,hash]),/Existing owner authority and one unused management preparation retry/));
 const before=await snapshot();
 await db.query('reset role');await install('20261203213500_initial_development_scope.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installation leaves historical authority, scope and execution untouched');
 const proof=async()=>(await one('select project_org_initial_development_scope($1,$2) p',[project,managerId])).p;
 const expected=await proof();
 if(!expected){
  const body=(await one("select pg_get_functiondef('project_org_initial_development_scope(uuid,uuid)'::regprocedure) body")).body;
  const predicate=body.split('IF NOT coalesce((')[1].split('),false) THEN RETURN NULL')[0];
  const clauses=[];let begin=0,depth=0,quoted=false;
  for(let i=0;i<predicate.length;i++){
   if(predicate[i]==="'"){if(quoted&&predicate[i+1]==="'"){i++;continue;}quoted=!quoted;continue;}
   if(quoted)continue;if(predicate[i]==='(')depth++;if(predicate[i]===')')depth--;
   if(!depth&&predicate.slice(i,i+5)===' AND '){clauses.push(predicate.slice(begin,i).trim());begin=i+5;i+=4;}
  }
  clauses.push(predicate.slice(begin).trim());
  const fields=clauses.map((clause,i)=>'('+clause+') c'+i).join(',');
  const state=await one('select '+fields+' from work_projects p join agent_missions manager on manager.id=p.active_mission_id join mission_assignments job on job.mission_id=manager.id join project_organization_nodes n on n.id::text=manager.project_evidence->>\'organizationNodeId\' join project_organization_authority authority on authority.project_id=p.id join project_organization_scope_grants parent_scope on parent_scope.node_id=n.id and parent_scope.scope_hash=p.approved_hash join project_organization_nodes coder on coder.parent_id=n.id and \'development\'=any(coder.tools) join project_organization_nodes reviewer on reviewer.parent_id=n.id and not \'development\'=any(reviewer.tools) where p.id=$1',[project]);
  console.error('INITIAL_SCOPE_FIXTURE_PREDICATES',JSON.stringify(clauses.filter((_,i)=>state?.['c'+i]!==true)));
 }
 assert.ok(expected,'Existing approved parent scope has one unambiguous developer recipient');
 assert.equal(expected.workerId,c.coder.id);assert.equal(expected.principalId,c.director.id);assert.equal(expected.scopeHash,p.approval_hash);assert.deepEqual(expected.paths,p.spec.allowedPaths);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update project_organization_authority set autonomous_execution=false where project_id=$1",[project]);
 await negative("update project_organization_scope_grants set paths=array['app/escape/'] where node_id=$1",[c.director.id]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[c.coder.id]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[c.reviewer.id]);
 await negative("update managed_agents set archived=true where id=$1",[c.coder.agent_id]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[c.again.id]);
 await negative("update work_projects set approval_hash=repeat('0',64) where id=$1",[project]);
 await negative('update work_projects set repository_id=null where id=$1',[project]);
 await negative("update repo_sync_runs set repository_full_name='different/repository' where id=$1",[p.repository_id]);
 // Test changed immutable approval/financial evidence through typed read-only
 // predicate variants; production event immutability stays enabled throughout.
 const definition=(await one("select pg_get_functiondef('project_org_initial_development_scope(uuid,uuid)'::regprocedure) body")).body;
 const start=definition.indexOf('EXISTS(SELECT 1 FROM project_events approval'),end=definition.indexOf("AND jsonb_typeof(p.spec->'milestones')",start);
 const approvalPredicate=definition.slice(start,end).trim();
 assert.equal((await one('select '+approvalPredicate+' ok from work_projects p join project_organization_authority authority on authority.project_id=p.id cross join (select now()-interval \'3 hours\' created_at) manager where p.id=$1',[project])).ok,false,'Scope approval must precede current management mission and follow authority');
 const financialStart=definition.indexOf('EXISTS(SELECT 1 FROM project_events e WHERE'),financialEnd=definition.indexOf('AND (SELECT count(*) FROM project_organization_nodes',financialStart);
 const financialPredicate=definition.slice(financialStart,financialEnd).trim().replace('project_events e','(select (jsonb_populate_record(null::project_events,$2::jsonb)).*) e');
 const financialRow=(await one("select to_jsonb(e) e from project_events e join project_organization_authority a on a.project_id=e.project_id and a.created_at=e.created_at where e.project_id=$1 and e.event='organization_financial_authority'",[project])).e;
 for(const changed of [{repository:'different/repository'},{repositoryId:randomUUID()}]){
  const altered={...financialRow,data:{...financialRow.data,terms:{...financialRow.data.terms,...changed}}};
  assert.equal((await one('select '+financialPredicate+' ok from work_projects p join project_organization_authority authority on authority.project_id=p.id where p.id=$1',[project,altered])).ok,false,'Changed non-null financial repository name or ID remains unauthorized');
 }
 await db.query('reset role');await db.query('set role authenticated');await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');
 await db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,c.actor,c.chat,hash]);
 const receipt=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'assignmentId'=$2",[project,manager.job])).data;
 assert.deepEqual(receipt.initialDevelopmentScope,expected);assert.equal(receipt.attemptsPreserved,1);
 const claim=(await one('select claim_mission_work() c')).c;assert.equal(claim.job.id,manager.job);assert.equal(claim.job.attempts,2);
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[manager.job,claim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic initial developer scope grant cannot purchase/));
 const rpc=async(name,args)=>name==='project_org_initial_development_scope'?(await one('select project_org_initial_development_scope($1,$2) value',[args.p_project,args.p_manager])).value:c.rpc(name,args);
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission,rpc}});
 await load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{throw Error('Existing developer scope propagation must not purchase management inference');});
 const grant=await one('select * from project_organization_scope_grants where node_id=$1',[c.coder.id]);
 assert.deepEqual(grant,{node_id:c.coder.id,parent_id:c.director.id,scope_hash:p.approval_hash,paths:p.spec.allowedPaths});
 assert.equal((await one('select count(*)::int n from project_organization_scope_grants where node_id=$1',[c.reviewer.id])).n,0,'Analysis-only reviewer receives no coding grant');
 assert.equal((await one('select count(*)::int n from project_work_packages where project_id=$1',[project])).n,0,'Package SMART is a separate management decision');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[manager.job])).n,0);
 const after=await snapshot();
 assert.deepEqual(after.project_events.find(e=>e.id===financialRow.id),financialRow,'Original null-label financial authorization remains byte-for-byte unchanged');
 for(const table of ['mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_exceptions'])assert.deepEqual(after[table],before[table],table+' unchanged by exact scope propagation');
 for(const j of before.mission_assignments.filter(j=>j.mission_id===c.child))assert.deepEqual(after.mission_assignments.find(a=>a.id===j.id),j);
 const current=after.work_projects.find(row=>row.id===project);assert.equal(current.approved_hash,p.approval_hash);assert.equal(current.cycles,0);assert.equal(current.deadline,p.deadline);
 assert.equal(await proof(),null,'Committed exact developer grant cannot repeat');
 const scheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.ok(scheduled.missionId);assert.notEqual(scheduled.missionId,managerId,'Existing scheduler advances to a distinct legitimate package-design turn');
 const nextClaim=(await one('select claim_mission_work() c')).c;assert.equal(nextClaim.mission.id,scheduled.missionId);
 await probe(async()=>{assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,100) ok',[nextClaim.job.id,nextClaim.job.lease,randomUUID(),'openai:gpt-5.3-codex'])).ok,true,'Subsequent real package design is not blocked by scope-only inference fence');});
 console.log('INITIAL_DEVELOPMENT_SCOPE_PASS: exact authenticated owner approval; retained null financial repository label; same zero-call manager resume; existing developer grant only; separate SMART package turn; historical scope, exceptions, receipts and authority preserved');
 await (await import('./assert-approved-management-retry.mjs')).assertApprovedManagementRetry(db,{...c,nextClaim});
}
