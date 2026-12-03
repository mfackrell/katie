import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

export async function assertSpecificationExecutionOwner(db,c){
 const {project,actor,chat,coder,reviewer,director,initial,plan,deadline,leaseProject,session,decide}=c;
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 const projectRow=async()=> (await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 const reject=async(action,pattern)=>{
  await db.query('savepoint specification_owner_negative');
  try{await assert.rejects(action,pattern);}finally{await db.query('rollback to savepoint specification_owner_negative');await db.query('release savepoint specification_owner_negative');}
 };
 // Synthetic completed research is the existing checkpoint, before any
 // specification mission or charge. All subsequent transitions use native RPCs.
 await db.query('reset role');
 const result='Reviewed source inventory for the original sum objective.';
 await db.query("update mission_assignments set status='completed',lease=null,lease_until=null,result=$2 where id=$1",[plan.id,{text:'Recorded source inventory'}]);
 await db.query("insert into mission_assignments(mission_id,job_key,role,agent_id,instruction,dependencies,status,result) values($1,'compose','compose',$2,'Compose researched source inventory','{}','completed',$4),($1,'review','review',$3,'Independently review source inventory',array['compose'],'completed',$5)",[initial.id,coder.agent_id,reviewer.agent_id,{text:result},{verdict:'pass',text:'Independent source review passed'}]);
 await db.query("update agent_missions set status='completed',result=$2 where id=$1",[initial.id,result]);
 await db.query("update mission_assignments set status='completed',lease=null,lease_until=null where mission_id in(select id from agent_missions where project_id=$1 and project_kind='management') and status<>'completed'",[project]);
 await db.query("update agent_missions set status='completed' where project_id=$1 and project_kind='management'",[project]);
 await db.query('update work_projects set active_mission_id=$2 where id=$1',[project,initial.id]);
 await db.query('set role service_role');
 assert.equal((await one("select finish_work_project($1,$2,'advance',$3) ok",[project,await leaseProject(),{result,reviewedMissionId:initial.id}])).ok,true);
 const input={kind:'specification',objective:'Specify the approved sum behavior using the retained source research',evidence:{reviewedResearch:{missionId:initial.id,result},deterministicModelFixture:true,...(process.env.KATIE_TEST_REJECTED_SPECIFICATION_CHECKPOINT==='1'?{projectProfile:'game'}:{})}};
 const count=async()=>one('select (select count(*)::int from agent_missions where project_id=$1) missions,(select count(*)::int from project_runs where project_id=$1) runs,(select cycles from work_projects where id=$1) cycles',[project]);
 const before=await count();
 await reject(async()=>db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),input]),/Assignment lacks appointed execution owner/);
 assert.deepEqual(await count(),before,'Rejected stale owner creates no mission/run/coding attempt');
 const detail='Project coordination error: Error; Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Assignment lacks appointed execution owner"}';
 for(let i=0;i<2;i++)assert.equal((await one("select finish_work_project($1,$2,'error',$3) ok",[project,await leaseProject(),{detail,impediment:{kind:'blocked',step:'specification',impediment:detail}}])).ok,true);
 const failed=await projectRow();assert.equal(failed.status,'failed');assert.equal(failed.active_mission_id,null);
 const snapshot=async()=>{
  const state={};
  for(const table of ['work_projects','agent_missions','mission_assignments','project_runs','project_events','mission_calls','project_organization_authority','project_organization_nodes','project_worker_contracts','project_worker_admissions'])state[table]=(await db.query('select to_jsonb(t) t from '+table+' t order by to_jsonb(t)::text')).rows;
  return state;
 };
 const saved=await snapshot();
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261202210000_specification_appointed_execution_owner.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261202210100_specification_coordination_resume.sql','utf8').replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
 assert.deepEqual(await snapshot(),saved,'Correction installation does not mutate any execution or authority row');
 const resume=(a=actor,ch=chat)=>db.query("select control_work_project($1,$2,$3,'resume') p",[project,a,ch]);
 await db.query('set role service_role');
 await reject(()=>resume(randomUUID()),/no rows|owner|scope|query returned/);
 await reject(()=>resume(actor,randomUUID()),/no rows|owner|scope|query returned/);
 const negative=async(sql,args=[])=>{
  await db.query('savepoint specification_resume_negative');
  try{await db.query('reset role');if(typeof sql==='function')await sql();else await db.query(sql,args);await db.query('set role service_role');await assert.rejects(resume(),/unstarted specification|coordination|authority/);}
  finally{await db.query('rollback to savepoint specification_resume_negative');await db.query('release savepoint specification_resume_negative');}
 };
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update work_projects set error_signature=md5('different') where id=$1",[project]);
 await negative("update work_projects set repeated_errors=1 where id=$1",[project]);
 await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
 await negative("update agent_missions set status='running' where id=$1",[initial.id]);
 await negative("update work_projects set objective=objective||' Changed objective.' where id=$1",[project]);
 await negative('update work_projects set token_allowance=token_allowance-1 where id=$1',[project]);
 await negative("update project_organization_nodes set status='blocked' where id=$1",[reviewer.id]);
 await negative("update project_runs set outcome='{}' where project_id=$1 and kind='research'",[project]);
 await negative("update mission_assignments set result='{}' where mission_id=$1 and role='review'",[initial.id]);
 await negative("insert into agent_missions(id,objective,team,max_minutes,status,project_id,project_kind) select gen_random_uuid(),'Already attempted specification',team,max_minutes,'completed',project_id,'specification' from agent_missions where id=$1",[initial.id]);
 await negative("insert into project_events(project_id,event,data) select project_id,'resume',jsonb_build_object('recovery','unstarted-specification-coordination','failureEventId',id) from project_events where project_id=$1 and event='failed' order by created_at desc,id desc limit 1",[project]);
 await negative(async()=>{
  // A retained uncertain call can predate attachment of a mission to a project.
  // Build that fixture using its ordinary mission records, without relaxing any
  // organization/SMART trigger on the actual source research or failed project.
  const retained=randomUUID();
  await db.query('select create_mission($1,$2,$3,120,null)',[retained,'Retained uncertain source call',[coder.agent_id,reviewer.agent_id]]);
  const job=(await one('select id from mission_assignments where mission_id=$1',[retained])).id;
  await db.query("insert into mission_calls(id,job_id,lease,model,reserved_tokens) values($1,$2,$3,'synthetic-nonexecuted-request',100)",[randomUUID(),job,randomUUID()]);
  await db.query("update agent_missions set project_id=$2,project_kind='research',status='completed' where id=$1",[retained,project]);
 });
 assert.deepEqual(await snapshot(),saved,'Rejected resumes retain all source and failure records');
 const resumed=(await resume()).rows[0].p;assert.equal(resumed.status,'running');
 const stable=p=>Object.fromEntries(Object.entries(p).filter(([key])=>!['status','detail','updated_at'].includes(key)));
 assert.deepEqual(stable(resumed),stable(failed),'Resume changes no authority, deadline, error counter, historical artifact or budget');
 assert.deepEqual(await count(),before);
 await db.query("select finish_work_project($1,$2,'child',$3)",[project,await leaseProject(),input]);
 const mission=(await one('select m.* from work_projects p join agent_missions m on m.id=p.active_mission_id where p.id=$1',[project]));
 assert.deepEqual(mission.team.map(a=>a.id),[coder.agent_id,reviewer.agent_id]);
 assert.notEqual(failed.team[0],coder.agent_id,'Historical conversational owner differs from appointed execution owner');
 const jobs=(await db.query('select * from mission_assignments where mission_id=$1 order by job_key',[mission.id])).rows;
 assert.equal(jobs.find(j=>j.role==='plan').status,'completed');
 const compose=jobs.find(j=>j.role==='compose'),review=jobs.find(j=>j.role==='review');
 assert.equal(compose.agent_id,coder.agent_id);assert.equal(review.agent_id,reviewer.agent_id);assert.deepEqual(review.dependencies,['compose']);
 assert.ok(jobs.every(j=>j.attempts===0),'Deterministic dispatch spends no worker attempt');
 assert.equal((await one('select count(*)::int n from mission_calls call join mission_assignments job on job.id=call.job_id where job.mission_id=$1',[mission.id])).n,0);
 await reject(()=>db.query("update mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1",[compose.id]),/SMART admission/);
 const manager=await session();assert.equal(manager.node.id,director.id);
 const task=job=>({objective:'Produce the original specification from reviewed research',deliverable:job.role==='review'?'Independent verdict on the specification':'Complete bounded specification',instruction:job.instruction,parentObjective:director.objective,capability:'analysis',acceptance:[{criterion:'Original requirements and source evidence remain intact',evidence:'Specification and independent review'}],inventory:[{item:'Reviewed research and original objective',contextChars:1000}],estimate:{basis:'declared_inventory',rationale:'One bounded reviewed specification',uncertainty:'Review may identify material omissions',tokens:1000,seconds:60},paths:[],tokens:process.env.KATIE_TEST_SPECIFICATION_SHARED_CAPACITY==='1'&&job.role==='compose'?32000:5000,maxAssignments:1,deadline});
 await decide(manager,[{action:'authorize_assignment',assignmentId:compose.id,smart:task(compose)},{action:'authorize_assignment',assignmentId:review.id,smart:task(review)}]);
 await db.query("update mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1",[compose.id]);
 assert.equal((await one('select count(*)::int n from project_worker_admissions where assignment_id=$1',[compose.id])).n,1,'Actual specification compose passes native SMART admission after legitimate commissioning');
 assert.deepEqual((await projectRow()).team,failed.team,'Project ownership roster is preserved');
 if(process.env.KATIE_TEST_SPECIFICATION_SHARED_CAPACITY==='1')await (await import('./assert-specification-shared-capacity.mjs')).assertSpecificationSharedCapacity(db,{...c,mission,compose,review});
 console.log('SPECIFICATION_APPOINTED_EXECUTION_OWNER_PASS: reproduced rollback; exact source roster; authenticated guarded resume; preserved history; native SMART admission');
}
