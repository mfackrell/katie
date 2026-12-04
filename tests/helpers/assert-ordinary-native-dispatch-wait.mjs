import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Exercise the established native preparation, worker poll, generic maintenance
// and authenticated controller against one real retained-package assignment.
export async function assertOrdinaryNativeDispatchWait(db,c){
 const {project,one,install,probe,development}=c,job=development.job;
 const prepared=(await one('select mission_development_task($1,$2) task',[job.id,job.lease])).task;
 assert.equal(prepared.id,job.id);
 await db.query("select transition_agent_task($1,'start',null)",[job.id]);
 if(process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1')await (await import('./assert-package-native-resources.mjs')).assertInitialNativeResourceProjection(db,c);
 assert.equal((await one('select project_org_prepare_native($1,$2) ok',[job.id,job.lease])).ok,true);
 const delegated=(await one('select to_jsonb(d) row from project_organization_native_delegations d where task_id=$1',[job.id])).row;
 assert.ok(delegated?.approval_id,'Real native preparation creates its existing delegated authority');
 const approval=(await one('select to_jsonb(a) row from benchmark_native_spending_approvals a where id=$1',[delegated.approval_id])).row;
 assert.equal(approval.task_id,job.id);assert.equal(approval.consumed_at,null);assert.equal(approval.revoked_at,null);
 const detail='Native task authority derived from the original owner envelope and management delegation. Awaiting trusted dispatch.';
 const save=async lease=>{
  const task=(await one("select save_project_development_dispatch($1,$2,'dispatching',$3,'{}') task",[job.id,lease,detail])).task;
  assert.equal(task.id,job.id);assert.deepEqual(task.external,{});
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','waiting_external',null,null) ok",[job.id,lease,{detail,external:{}}])).ok,true);
 };
 await save(job.lease);
 // Old maintenance mistakes a valid unclaimed native grant for abandoned
 // generic GitHub issue dispatch, then blocks the second ordinary worker poll.
 assert.equal((await one('select recover_project_development_dispatch($1) ok',[job.id])).ok,true);
 assert.equal((await one('select recover_project_development_dispatch($1) ok',[job.id])).ok,false,'Same-timestamp maintenance is initially idempotent');
 const polling=(await one('select claim_mission_work() c')).c;
 assert.equal(polling.job.id,job.id);await save(polling.job.lease);
 // This fixture is enclosed by one transaction; model the later cron's wall
 // clock without resetting attempts, evidence, receipts or any authority.
 await db.query('reset role');await db.query("update mission_assignments set updated_at=now()+interval '1 second',available_at=now() where id=$1",[job.id]);await db.query('set role service_role');
 assert.equal((await one('select recover_project_development_dispatch($1) ok',[job.id])).ok,false);
 const blocked=(await one('select to_jsonb(j) row from mission_assignments j where id=$1',[job.id])).row;
 assert.equal(blocked.status,'failed');assert.match(blocked.detail,/Equivalent dispatch recovery was already attempted/);
 assert.equal((await one('select status from work_projects where id=$1',[project])).status,'blocked');
 const snapshot=async()=>{
  const state=await c.snapshot();
  for(const table of ['agent_tasks','project_organization_native_delegations','benchmark_native_spending_approvals','benchmark_budget_accounts','benchmark_budget_calls','benchmark_dollar_exposures','project_work_packages','project_work_package_attempts','project_organization_scope_grants','project_execution_windows'])
   state[table]=(await db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text')).rows.map(r=>r.row);
  return state;
 };
 const before=await snapshot();
 await db.query('reset role');await install('20261203234500_ordinary_native_dispatch_wait.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installation changes no existing state');
 const proof=async()=>(await one('select project_org_native_dispatch_wait($1,$2) p',[project,job.id])).p;
 assert.ok(await proof(),'The exact false recovery blocker retains executable native authority');
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update project_organization_authority set autonomous_execution=false where project_id=$1",[project]);
 await negative("update project_organization_scope_grants set paths=array['app/escape/'] where node_id=$1",[c.coder.id]);
 await negative("update benchmark_native_spending_approvals set revoked_at=now() where id=$1",[approval.id]);
 await negative("update agent_tasks set external=external||'{\"attempted\":true}' where id=$1",[job.id]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[job.id]);
 for(const role of ['anon','authenticated']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const resumed=await snapshot(),current=resumed.mission_assignments.find(j=>j.id===job.id);
 assert.equal(current.status,'waiting_external');assert.equal(current.attempts,blocked.attempts);assert.deepEqual(current.result,blocked.result,'False recovery evidence remains recorded');
 assert.deepEqual(current.payload,blocked.payload);assert.equal(current.instruction,blocked.instruction);
 for(const table of ['agent_tasks','mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_scope_grants','project_organization_exceptions','project_organization_native_delegations','benchmark_native_spending_approvals','benchmark_budget_accounts','benchmark_budget_calls','benchmark_dollar_exposures','project_work_packages','project_work_package_attempts','project_execution_windows'])assert.deepEqual(resumed[table],before[table],table+' is preserved by owner resume');
 for(const row of before.mission_assignments.filter(j=>j.id!==job.id))assert.deepEqual(resumed.mission_assignments.find(j=>j.id===row.id),row,'Other assignment history remains unchanged');
 for(const row of before.project_events)assert.deepEqual(resumed.project_events.find(e=>e.id===row.id),row,'Existing recovery and provider events remain unchanged');
 const stable=await snapshot();
 for(let n=0;n<3;n++){
  assert.equal((await one('select recover_project_development_dispatch($1) ok',[job.id])).ok,false);
  await db.query('select project_dispatch_recovery_candidates()');
 }
 assert.deepEqual(await snapshot(),stable,'Repeated generic maintenance does not consume native waiting work or recovery attempts');
 assert.equal((await one('select developer_claim_dispatch($1,$2) ok',[approval.id,'e'.repeat(40)])).ok,true,'The same authenticated native dispatcher can still claim the existing prepared approval');
 assert.equal((await one('select developer_claim_dispatch($1,$2) ok',[approval.id,'e'.repeat(40)])).ok,false,'Native dispatch remains exactly once');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[job.id])).n,0);
 if(process.env.KATIE_TEST_NATIVE_PACKAGE_RESOURCES==='1')await (await import('./assert-package-native-resources.mjs')).assertPackageNativeResources(db,{...c,approval,delegated,job,snapshot});
 console.log('ORDINARY_NATIVE_DISPATCH_WAIT_PASS: actual native preparation and unchanged worker poll; reproduced generic false recovery; authenticated same-owner resume; repeated maintenance no-op; exact existing dispatch claim; history, budgets and approval preserved');
}
