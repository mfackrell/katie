import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

export async function assertSpecificationCapacityRecovery(db,c){
 const {project,mission,compose,director,coder,leaseProject,job,one}=c;
 const strip=source=>source.replace(/^(?:BEGIN|COMMIT);\s*$/gmi,'');
 const install=async(path)=>db.query(strip(readFileSync('supabase/migrations/'+path,'utf8')));
 await db.query('savepoint specification_capacity_recovery');
 try{
  await db.query('reset role');
  await install('20261128204800_ordinary_mission_provider_receipts.sql');
  const source=readFileSync('supabase/migrations/20261201174500_lifecycle_request_admission.sql','utf8');
  const start=source.indexOf('CREATE OR REPLACE FUNCTION public.recover_mission_credit_failure(');assert.ok(start>0);
  await db.query(strip(source.slice(start)));
  await install('20261202150000_local_admission_deadline_continuity.sql');
  // Install the exact current recovery amendments without reapplying the
  // separate project watchdog-clock patch to this older fixture controller.
  const watchdog=readFileSync('supabase/migrations/20261202152500_local_admission_watchdog_continuity.sql','utf8');
  const recoveryStart=watchdog.indexOf('-- Complete that same one-shot recovery');assert.ok(recoveryStart>0);
  await db.query(strip(watchdog.slice(recoveryStart)));
  assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='recover_mission_credit_failure(uuid)'::regprocedure")).hash,'6a3ee2a23de40642aa8dd4d0d90b8162','Recovery predecessor matches actual production');
  await db.query('set role service_role');
  assert.equal(job.attempts,1,'Real native claim consumed one recorded attempt');
  const detail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.';
  const failure={detail,diagnostic:{stage:'compose',errorType:'MissionModelFailure',acceptedIssue:false},admissionDenied:true,
   admissionReason:'Specification compose request needs 24371 tokens plus 0 execution-output headroom; stage allowance remaining 30000, mission allowance remaining 32000, protected future stages 88000. No provider call was authorized.',
   attemptedModels:['openai:gpt-5.3-codex'],remainingTokens:32000,requestedTokens:112371};
  await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[job.id,job.lease,failure]);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'The specification worker failed before its result could be verified: '+detail,impediment:{kind:'blocked',step:'specification',impediment:detail}}]);
  await db.query('reset role');
  const exception=randomUUID();
  await db.query("insert into project_organization_exceptions(id,project_id,origin_id,owner_id,reason,detail) values($1,$2,$3,$3,'resources','Reported resource shortage remains open until completed execution evidence resolves it')",[exception,project,director.id]);
  await db.query('set role service_role');
  const snapshot=async()=>{
   const rows={};
   for(const table of ['work_projects','agent_missions','mission_assignments','project_runs','project_events','mission_calls','project_organization_authority','project_organization_nodes','project_worker_contracts','project_worker_admissions','project_organization_exceptions'])rows[table]=(await db.query('select to_jsonb(t) t from '+table+' t order by to_jsonb(t)::text')).rows;
   return rows;
  };
  const before=await snapshot();
  const recover=async()=>(await one('select recover_mission_credit_failure($1) ok',[project])).ok;
  assert.equal(await recover(),false,'Existing provider/routing-only recovery rejects the observed zero-call arithmetic refusal');
  const functionSecurity=async()=>one("select prosecdef,proacl::text acl,proconfig from pg_proc where oid='recover_mission_credit_failure(uuid)'::regprocedure");
  const security=await functionSecurity();
  await db.query('reset role');await install('20261202213100_specification_capacity_admission_recovery.sql');await db.query('set role service_role');
  assert.deepEqual(await functionSecurity(),security,'Recovery privileges are unchanged');
  assert.deepEqual(await snapshot(),before,'Installing correction changes no retained state');
  const probe=async(fn)=>{await db.query('savepoint capacity_recovery_negative');try{await fn();}finally{await db.query('rollback to savepoint capacity_recovery_negative');await db.query('release savepoint capacity_recovery_negative');}};
  const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await recover(),false,sql);});
  await negative("update work_projects set objective=objective||' Changed objective' where id=$1",[project]);
  await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
  await negative('update work_projects set token_allowance=100000 where id=$1',[project]);
  await negative("update project_organization_nodes set status='blocked' where id=$1",[coder.id]);
  await negative("update project_organization_nodes set status='blocked' where id=$1",[director.id]);
  await negative("update agent_missions set deadline=now()-interval '1 second' where id=$1",[mission.id]);
  await negative('update agent_missions set token_allowance=110000 where id=$1',[mission.id]);
  await negative('update agent_missions set calls=1 where id=$1',[mission.id]);
  await negative('update mission_assignments set attempts=2 where id=$1',[job.id]);
  await negative("update mission_assignments set result=jsonb_set(result,'{requestedTokens}','112372') where id=$1",[job.id]);
  await negative("update mission_assignments set result=result||'{\"text\":\"Already executed output\"}'::jsonb where id=$1",[job.id]);
  await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[job.id]);
  assert.deepEqual(await snapshot(),before,'All rejected recovery attempts preserve history and authority');
  assert.equal(await recover(),true,'Same zero-call specification resumes under its unchanged signed authority');
  const after=await snapshot();
  for(const table of ['project_runs','mission_calls','project_organization_authority','project_organization_nodes','project_worker_contracts','project_worker_admissions','project_organization_exceptions'])assert.deepEqual(after[table],before[table],table+' remains unchanged');
  for(const old of before.project_events)assert.deepEqual(after.project_events.find(row=>row.t.id===old.t.id),old,'Existing event remains immutable');
  const event=after.project_events.find(row=>row.t.event==='mission_provider_availability_recovered'&&row.t.data.jobId===job.id)?.t;
  assert.ok(event);assert.equal(event.data.localAdmissionRecovery,true);assert.equal(event.data.specificationCapacityRecovery,true);assert.equal(event.data.priorAttempts,1);assert.deepEqual(event.data.priorResult,failure);
  const resumed=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[job.id])).j;
  assert.equal(resumed.status,'queued');assert.equal(resumed.attempts,1);assert.deepEqual(resumed.result,{...failure,providerAvailabilityRecovery:true});
  const resumedProject=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
  const stableProject=p=>Object.fromEntries(Object.entries(p).filter(([key])=>!['status','detail','updated_at'].includes(key)));
  assert.deepEqual(stableProject(resumedProject),stableProject(before.work_projects.find(row=>row.t.id===project).t));
  for(const old of before.mission_assignments.filter(row=>row.t.id!==job.id))assert.deepEqual(after.mission_assignments.find(row=>row.t.id===old.t.id),old,'Sibling assignment remains unchanged');
  const missionCount=(await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n;
  assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null,'Open resource exceptions do not buy management inference before retained execution');
  assert.equal((await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n,missionCount);
  assert.equal((await one('select status from project_organization_exceptions where id=$1',[exception])).status,'open');
  await probe(async()=>{
   await db.query('reset role');
   await db.query("update work_projects set status='blocked',lease=null,lease_until=null where id=$1",[project]);
   await db.query("update agent_missions set status='blocked' where id=$1",[mission.id]);
   await db.query("update mission_assignments set status='failed',detail=$2,result=$3 where id=$1",[job.id,detail,failure]);
   await db.query('set role service_role');assert.equal(await recover(),false,'Immutable existing recovery receipt prohibits replay');
  });
  const reclaimed=(await one('select claim_mission_work() c')).c;
  assert.equal(reclaimed.job.id,job.id);assert.equal(reclaimed.job.attempts,2,'Reclaim preserves the historical failed admission attempt');
  assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[job.id])).n,1,'Existing maxAssignments=1 admission is reused');
  const capacity=(await one('select specification_call_capacity($1,$2) c',[job.id,reclaimed.job.lease])).c;
  assert.equal(capacity.remainingTokens,120000);assert.equal(capacity.stageRemainingTokens,30000);
  await c.budget.assertSpecificationStageCapacity({...c.claim,job:reclaimed.job},24371);
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,24371) ok',[job.id,reclaimed.job.lease,randomUUID(),'openai:gpt-5.3-codex'])).ok,true,'Recovered native claim can reserve its actual request without new authority');
  console.log('SPECIFICATION_CAPACITY_RECOVERY_PASS: exact production predecessor; zero-call refusal; signed owner and resource negatives; unchanged attempts, exceptions, grants and history; no management loop; one-shot retained assignment');
 }finally{await db.query('rollback to savepoint specification_capacity_recovery');await db.query('release savepoint specification_capacity_recovery');}
}
