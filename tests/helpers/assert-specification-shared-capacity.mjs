import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {modules} from './load-project-modules.mjs';

export async function assertSpecificationSharedCapacity(db,c){
 const {project,mission,compose,review,coder,director,leaseProject}=c;
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 const install=async(path)=>db.query(readFileSync(path,'utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 await db.query('reset role');
 // Install the canonical capacity definition and its current delegated clamp.
 // The surrounding fixture already has real SMART/organization/native guards;
 // this is the source migration itself, not a replacement test implementation.
 const source=readFileSync('supabase/migrations/20261201022000_provider_failure_checkpoint.sql','utf8');
 const start=source.indexOf('CREATE OR REPLACE FUNCTION public.mission_call_capacity(');
 const end=source.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_admit(',start);
 assert.ok(start>0&&end>start);await db.query(source.slice(start,end));
 await install('supabase/migrations/20261202164000_delegated_mission_capacity.sql');
 const installed=(await db.query("select proname,md5(prosrc) hash from pg_proc where oid in ('mission_call_capacity(uuid,uuid)'::regprocedure,'specification_call_capacity(uuid,uuid)'::regprocedure) order by proname")).rows;
 assert.deepEqual(installed,[{proname:'mission_call_capacity',hash:'faca936c06615881eafa04a7ea291405'},{proname:'specification_call_capacity',hash:'7872134f4a5e42521624854b197d41ac'}],'Canonical fixture definitions match both read-only production baselines before correction');
 await db.query('set role service_role');
 await db.query('select project_org_schedule($1,$2)',[project,await leaseProject()]);
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query("update mission_assignments set status='queued',lease=null,lease_until=null where id=$1",[compose.id]);
 await db.query('set role service_role');
 const claimed=(await one('select claim_mission_work() c')).c;assert.equal(claimed.job.id,compose.id);assert.equal(claimed.job.attempts,1);
 const job=claimed.job;
 const cap=async(id=job.id,lease=job.lease)=>(await one('select mission_call_capacity($1,$2) c',[id,lease])).c;
 const spec=async(id=job.id,lease=job.lease)=>(await one('select specification_call_capacity($1,$2) c',[id,lease])).c;
 const budget=modules({'@/lib/missions/store':{rpc:async(name,args)=>{assert.equal(name,'specification_call_capacity');return spec(args.p_id,args.p_lease);}}})('@/lib/missions/request-budget');
 const claim={mission:{...mission,project_kind:'specification'},job};
 assert.equal((await cap()).remainingTokens,32000);
 assert.equal((await spec()).stageRemainingTokens,30000);
 await assert.rejects(budget.assertSpecificationStageCapacity(claim,24371),error=>error.requestedTokens===112371&&error.capacity.remainingTokens===32000,'Reproduce actual production false denial');
 const protectedFunctions=['reserve_mission_call(uuid,uuid,uuid,text,integer)','project_org_call_guard()','project_smart_admit(uuid,bigint)'];
 const definitions=async()=> (await db.query('select oid::regprocedure::text name,prosrc,prosecdef,proacl::text acl from pg_proc where oid=any($1::regprocedure[]) order by name',[protectedFunctions])).rows;
 const guards=await definitions();
 await db.query('reset role');await install('supabase/migrations/20261202213000_specification_shared_capacity.sql');
 assert.deepEqual(await definitions(),guards,'Atomic reservation, SMART and financial/node guards remain unchanged');
 await db.query('set role service_role');
 assert.equal((await cap()).remainingTokens,32000,'Generic capacity still enforces this worker allocation');
 assert.equal((await cap()).sharedRemainingTokens,120000);
 assert.equal((await spec()).remainingTokens,120000);
 assert.equal((await spec()).stageRemainingTokens,30000);
 await budget.assertSpecificationStageCapacity(claim,24371);
 await assert.rejects(budget.assertSpecificationStageCapacity(claim,30001),/stage allowance/);
 const probe=async(action)=>{await db.query('savepoint specification_capacity_probe');try{await action();}finally{await db.query('rollback to savepoint specification_capacity_probe');await db.query('release savepoint specification_capacity_probe');}};
 for(const node of [coder.id,director.id])await probe(async()=>{
  await db.query('reset role');await db.query("update project_organization_nodes set status='blocked' where id=$1",[node]);await db.query('set role service_role');
  assert.equal((await cap()).remainingTokens,0);assert.equal((await spec()).stageRemainingTokens,0);
  assert.equal((await spec()).remainingTokens,120000,'Shared projection does not masquerade as worker authority');
  await assert.rejects(budget.assertSpecificationStageCapacity(claim,100),/stage allowance/);
  await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,100)',[job.id,job.lease,randomUUID(),'openai:gpt-5.3-codex']),/authority|resources/i);
 });
 await probe(async()=>{
  await db.query('reset role');await db.query('update work_projects set token_allowance=100000 where id=$1',[project]);await db.query('set role service_role');
  assert.equal((await cap()).sharedRemainingTokens,100000);assert.equal((await spec()).remainingTokens,100000);
  await assert.rejects(budget.assertSpecificationStageCapacity(claim,24371),error=>error.requestedTokens===112371&&error.capacity.remainingTokens===100000,'Parent cap still protects future stages');
 });
 for(const lease of [null,randomUUID()]){assert.equal((await cap(job.id,lease)).authorized,false);assert.equal(await spec(job.id,lease),null);}
 await probe(async()=>{
  await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,32001)',[job.id,job.lease,randomUUID(),'openai:gpt-5.3-codex']),/SMART cumulative token authority exhausted/);
 });
 await probe(async()=>{
  const call=randomUUID();
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,24371) ok',[job.id,job.lease,call,'openai:gpt-5.3-codex'])).ok,true,'Actual request passes unchanged native reservation');
  assert.equal((await cap()).remainingTokens,7629);assert.equal((await cap()).sharedRemainingTokens,95629);
  assert.equal((await spec()).stageRemainingTokens,5629,'Current reserved usage remains charged to stage and worker');
 });
 await probe(async()=>{
  await db.query("select commit_mission_work($1,$2,$3,'[]','completed',null,null)",[job.id,job.lease,{text:'Synthetic specification for a native worker-capacity probe.'}]);
  const lease=randomUUID();await db.query("update mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where id=$1",[review.id,lease]);
  const reviewer=await one('select * from mission_assignments where id=$1',[review.id]);
  assert.equal((await cap(review.id,lease)).remainingTokens,5000);
  assert.equal((await spec(review.id,lease)).stageRemainingTokens,5000,'Smaller reviewer SMART allocation clamps its larger stage allowance');
  await assert.rejects(budget.assertSpecificationStageCapacity({...claim,job:reviewer},6000),/stage allowance/);
  await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,6000)',[review.id,lease,randomUUID(),'openai:gpt-5.3-codex']),/SMART cumulative token authority exhausted/);
 });
 await (await import('./assert-specification-capacity-recovery.mjs')).assertSpecificationCapacityRecovery(db,{...c,job,claim,budget,one});
 if(process.env.KATIE_TEST_REJECTED_SPECIFICATION_CHECKPOINT==='1')await (await import('./assert-retained-rejected-specification.mjs')).assertRetainedRejectedSpecification(db,{...c,job,claim,budget,one});
 console.log('SPECIFICATION_SHARED_CAPACITY_PASS: production-sized request; independent SMART/node/stage/parent caps; native reservation unchanged');
}
