import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function assertExpiredAssessmentRelease({db,ids,newSha,newDeployment}) {
 const protectedNames="('project_org_retest_set_release_gate','project_org_package_nonbillable_checkpoint','project_org_package_checkpoint_live','project_org_package_final_assessment_release_live','project_org_package_checkpoint_dispatch_live','project_org_package_execution_request')";
 const definitions=async()=>(await db.query(`select proname,prosrc,proacl from pg_proc where proname in ${protectedNames} order by proname`)).rows;
 const beforeDefinitions=await definitions();
 const gate=(action,sha=newSha,dep=newDeployment,gen=73)=>db.query('select project_org_retest_set_release_gate($1,$2,$3,$4,$5)',[ids.project,sha,dep,action,gen]);
 const locked=async()=>{
  const r=(await db.query('select project_org_package_checkpoint_live($1) paid,project_org_package_nonbillable_checkpoint($1) checkpoint,project_org_package_execution_request($2,$3,$4,$5) request',[ids.project,ids.task,'123','input-count',null])).rows[0];
  assert.deepEqual(r,{paid:false,checkpoint:null,request:false});
 };
 const state=async()=>(await db.query(`select jsonb_build_object(
  'project',(select jsonb_agg(to_jsonb(x)) from work_projects x),
  'package',(select jsonb_agg(to_jsonb(x)) from project_work_packages x),
  'authority',(select jsonb_agg(to_jsonb(x)) from project_provider_execution x),
  'window',(select jsonb_agg(to_jsonb(x)) from project_execution_windows x),
  'continuation',(select jsonb_agg(to_jsonb(x)) from project_package_checkpoint_continuations x),
  'receipt',(select jsonb_agg(to_jsonb(x)) from project_package_corrective_receipts x),
  'missions',(select jsonb_agg(to_jsonb(x) order by id) from agent_missions x),
  'jobs',(select jsonb_agg(to_jsonb(x) order by id) from mission_assignments x),
  'requests',(select jsonb_agg(to_jsonb(x) order by id) from project_provider_requests x)) state`)).rows[0].state;
 // Seed a past authenticated window in this isolated fixture only. Production
 // migration contains no data writes and never changes any signed cutoff.
 await db.query('begin');
 try {
  await db.query("update project_package_checkpoint_continuations set cutoff=authorized_at+interval '1 hour'");
  for(const table of ['work_projects','project_work_packages','project_provider_execution','project_organization_nodes'])
   await db.query(`update ${table} set deadline=(select cutoff from project_package_checkpoint_continuations)`);
  await db.query('update project_execution_windows set cutoff=(select cutoff from project_package_checkpoint_continuations)');
  await db.query("update work_projects set status='failed'");
  await db.query('update project_package_checkpoint_continuations set renewed_fingerprint=project_org_package_execution_fingerprint(package_id)');
  await locked();
  await db.query('savepoint predecessor');
  await assert.rejects(gate('closed'),/Exact original project release authority/);
  await db.query('rollback to savepoint predecessor');
  const before=await state();
  // Strip only migration transaction wrappers to retain fixture rollback.
  await db.query(readFileSync('supabase/migrations/20261201190000_expired_assessment_release_maintenance.sql','utf8').replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,''));
  assert.deepEqual(await definitions(),beforeDefinitions,'all paid predicates and privileged setter remain byte-for-byte unchanged');
  const negative=async(sql,args=[])=>{
   await db.query('savepoint negative');
   try { await db.query(sql,args); await assert.rejects(gate('closed'),undefined,sql); }
   finally { await db.query('rollback to savepoint negative'); }
  };
  for(const sql of [
   "update work_projects set status='running'",
   "update work_projects set phase='development'",
   'update work_projects set active_mission_id=gen_random_uuid()',
   'update work_projects set lease=gen_random_uuid()',
   'update mission_assignments set lease=gen_random_uuid()',
   "update agent_tasks set status='submitted'",
   "update project_provider_requests set resolved_at=null where operation='inference'",
   "update project_provider_requests set provider_receipt='altered' where operation='inference'",
   'update project_provider_execution set owner_id=gen_random_uuid()',
   'update project_execution_windows set owner_id=gen_random_uuid()',
   "update project_work_packages set status='review'",
   "update project_work_packages set evidence='{}'",
   "update work_projects set verified_sha=repeat('9',40)",
   "update work_projects set approval_hash='wrong'",
   "update work_projects set token_allowance=600001",
   "update project_package_checkpoint_continuations set terms=jsonb_set(terms,'{additionalPaidRetries}','1')",
   "update project_package_checkpoint_continuations set cutoff=cutoff+interval '1 second'",
   "update project_package_checkpoint_continuations set renewed_fingerprint='wrong'",
   "delete from project_events where event='single_package_development_completed'",
   "update project_retest_production_release_gate set alias_name='other.vercel.app'",
  ]) await negative(sql);
  await negative("insert into agent_missions(id,project_id,project_kind,status) values(gen_random_uuid(),$1,'assessment','completed')",[ids.project]);
  await negative("insert into project_provider_requests select gen_random_uuid(),operation,worker_id,mission_id,project_id,started_at,resolved_at,request_hash,assignment_id,provider_receipt,execution_attempt from project_provider_requests where operation='inference'");
  for(const role of ['anon','authenticated','service_role']) {
   await db.query('savepoint permissions');
   try {await db.query('set local role '+role);await assert.rejects(gate('closed'),{code:'42501'});}
   finally {await db.query('rollback to savepoint permissions');}
  }
  await db.query('savepoint stale');await assert.rejects(gate('closed',newSha,newDeployment,72),/generation changed/);await db.query('rollback to savepoint stale');
  await gate('closed');await locked();
  await db.query('savepoint replay');await assert.rejects(gate('closed'),/generation changed/);await db.query('rollback to savepoint replay');
  await gate('active','4'.repeat(40),'dpl_MaintenanceFixture',74);await locked();
  assert.deepEqual(await state(),before,'release transitions preserve every execution record and consumed allowance');
  assert.deepEqual(await definitions(),beforeDefinitions);
  assert.equal((await db.query("select count(*) n from project_events where event='mission79_release_gate_transition' and (data->>'priorGeneration')::int in(73,74)")).rows[0].n,'2');
  console.log('EXPIRED_ASSESSMENT_RELEASE_MAINTENANCE_PASS: privileged close/open only; paid execution remains denied');
 } finally {await db.query('rollback');}
}
