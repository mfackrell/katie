import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';

export async function assertBoundReadonlySmartContext(db){
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261129214000_bound_readonly_smart_context.sql','utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 const c=await createUncommissionedResearchFixture(db),{one,project,plan,mission}=c;
 const s=await c.session();
 const smart={...c.contract,inventory:[{item:'Complete authenticated prior-project evidence and mission objective',contextChars:23362}]};
 const probe=async(action)=>{await db.query('savepoint context_probe');try{return await action();}finally{await db.query('rollback to savepoint context_probe');await db.query('release savepoint context_probe');}};
 const command=()=>c.decide(s,[{action:'authorize_assignment',assignmentId:plan.id,smart}]);
 await probe(async()=>{
  await command();
  assert.equal((await one('select count(*)::int n from project_worker_contracts where target_assignment=$1',[plan.id])).n,1);
  assert.equal((await one('select config from managed_agents where id=$1',[plan.agent_id])).config.maxInputChars,16000,'Raw owner-message limit is unchanged');
 });
 for(const [kind,role] of [['specification','compose'],['assessment','review']])await probe(async()=>{
  await db.query('reset role');await db.query('update work_projects set phase=$2 where id=$1',[project,kind]);await db.query('update agent_missions set project_kind=$2 where id=$1',[mission.id,kind]);
  await db.query('update mission_assignments set role=$2 where id=$1',[plan.id,role]);
  await db.query('set role service_role');await command();
 });
 await probe(async()=>{
  await db.query('reset role');await db.query("update mission_assignments set role='work',payload='{\"capability\":\"analysis\"}' where id=$1",[plan.id]);
  await db.query('set role service_role');await command();
 });
 await probe(async()=>{
  smart.inventory[0].contextChars=48000;
  try{await assert.rejects(command,/SMART estimated workload exceeds/);}finally{smart.inventory[0].contextChars=23362;}
 });
 for(const [sql,args] of [
  ["update agent_missions set project_kind='development' where id=$1",[mission.id]],
  ["update agent_missions set project_id=null where id=$1",[mission.id]],
  ["update agent_missions set status='blocked' where id=$1",[mission.id]],
  ["update agent_missions set deadline=now()-interval '1 second' where id=$1",[mission.id]],
  ["update agent_missions set project_evidence=project_evidence-'previousMissionId' where id=$1",[s.missionId]],
  ["update mission_assignments set role='development' where id=$1",[plan.id]],
  ["update mission_assignments set role='work',payload='{\"capability\":\"development\"}' where id=$1",[plan.id]],
  ["update mission_assignments set payload='{\"development_input\":\"code\"}' where id=$1",[plan.id]],
  ["update mission_assignments set agent_id=$2 where id=$1",[plan.id,c.reviewer.agent_id]],
 ])await probe(async()=>{
  await assert.rejects(async()=>{
   await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');
   await command();
  },/SMART estimated workload exceeds|Immediate worker reporting|Execution outside|Coding scope not delegated to worker/);
 });
 // The private contract body is called as fixture administrator for these
 // otherwise unreachable invalid bindings. Public commands never acquire this
 // privilege; the assertions prove no package/unbound sizing exception exists.
 const privateContract=(worker=c.coder.id,target=plan.id,pkg=null,work=null)=>db.query('select project_smart_contract($1,$2,$3,$4,$5,$6,$7,$8)',[s.job,s.lease,worker,'plan',smart,pkg,work,target]);
 for(const [worker,target,pkg,work] of [
  [c.reviewer.id,plan.id,null,null],[c.coder.id,null,null,null],
  [c.coder.id,plan.id,randomUUID(),null],[c.coder.id,plan.id,null,randomUUID()]
 ])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>privateContract(worker,target,pkg,work),/SMART estimated workload exceeds/);});
 await probe(async()=>{await db.query("select control_work_project($1,$2,$3,'pause')",[project,c.actor,c.chat]);await assert.rejects(command,/Live management assignment required/);});
 assert.equal((await one('select count(*)::int n from project_worker_contracts where target_assignment=$1',[plan.id])).n,0);
 await command();
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 console.log('BOUND_READONLY_SMART_CONTEXT_NATIVE_PASS');
}
