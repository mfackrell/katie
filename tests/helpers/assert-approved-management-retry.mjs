import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {retainedPackageFixture,assertRetainedPackageCommissioning} from './assert-retained-package-commissioning.mjs';

export async function assertApprovedManagementRetry(db,c){
 const {project,one,install,snapshot,probe,leaseProject,nextClaim:first}=c;
 const rejection={detail:'Management response is not a JSON command batch',managementCommandRejection:{code:'invalid_json',action:null,reason:'Management response is not a JSON command batch',targets:[],position:null,priorAppointments:0}};
 const paid=async(claim)=>{
  const ids=[];
  for(const [reserve,operation,tokens] of [['reserve_mission_routing_call','routing',120],['reserve_mission_routing_call','routing',90],['reserve_mission_call','execution',250]]){
   const id=randomUUID();ids.push(id);
   assert.equal((await one('select '+reserve+'($1,$2,$3,$4,1000) ok',[claim.job.id,claim.job.lease,id,'openai:gpt-5.3-codex'])).ok,true);
   await db.query('select finish_mission_call($1,$2)',[id,tokens]);
   await db.query('select finish_mission_call($1,$2,$3)',[id,tokens,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:tokens}}]);
  }
  // The enclosing synthetic fixture uses one transaction. Align its observed
  // receipt clock with its now()-based job completion, preserving all usage.
  await db.query('reset role');await db.query("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{observedAt}',to_jsonb(now())) where job_id=$1",[claim.job.id]);await db.query('set role service_role');
  return ids;
 };
 await paid(first);
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[first.job.id,first.job.lease,rejection])).ok,true);
 const oldScheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(oldScheduled.blocked,'Project management cannot achieve its objective within bounded retry authority','Reproduce historical failures consuming first approved-scope decision');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:oldScheduled.blocked}]);
 // Separate prior synthetic block chronology before the immutable baseline;
 // otherwise unrelated earlier blocks share this transaction's exact now().
 await db.query('reset role');await db.query("update project_events set created_at=created_at-interval '1 second' where project_id=$1 and event='block' and created_at=now() and data->>'detail'<>$2",[project,oldScheduled.blocked]);await db.query('set role service_role');
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/milestone is blocked or expired/));
 const before=await snapshot();
 await db.query('reset role');await install('20261203221000_approved_management_retry.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installing scoped epoch and response checkpoint changes no execution history');
 const proof=async()=>(await one('select project_org_approved_management_retry($1,$2) p',[project,first.mission.id])).p;
 const expected=await proof();
 if(!expected){
  const body=(await one("select pg_get_functiondef('project_org_approved_management_retry(uuid,uuid)'::regprocedure) body")).body;
  const predicate=body.split('IF NOT coalesce((')[1].split('),false) THEN RETURN NULL')[0].replace('manager.routing_calls BETWEEN 1 AND 2','(manager.routing_calls BETWEEN 1 AND 2)');
  const clauses=[];let begin=0,depth=0,quoted=false;
  for(let i=0;i<predicate.length;i++){if(predicate[i]==="'"){if(quoted&&predicate[i+1]==="'"){i++;continue;}quoted=!quoted;continue;}if(quoted)continue;if(predicate[i]==='(')depth++;if(predicate[i]===')')depth--;if(!depth&&predicate.slice(i,i+5)===' AND '){clauses.push(predicate.slice(begin,i).trim());begin=i+5;i+=4;}}
  clauses.push(predicate.slice(begin).trim());
  const state=await one('select '+clauses.map((v,i)=>'('+v.replace(/\bfailures=1/,'counts.failures=1')+') c'+i).join(',')+" from work_projects p join agent_missions manager on manager.id=p.active_mission_id join mission_assignments job on job.mission_id=manager.id join project_organization_nodes principal on principal.id::text=manager.project_evidence->>'organizationNodeId' join project_organization_authority authority on authority.project_id=p.id left join lateral(select * from project_events where project_id=p.id and event='approve' and data->>'approval_hash'=p.approved_hash order by created_at,id limit 1) approval on true left join project_events blocked on blocked.project_id=p.id and blocked.event='block' and blocked.created_at=p.updated_at cross join lateral(select count(*) failures from agent_missions m where m.project_id=p.id and m.project_kind='management' and m.project_evidence->>'organizationNodeId'=principal.id::text and m.status in('blocked','stopped') and m.created_at>=approval.created_at and not project_management_context_preparation_failed(m.id)) counts where p.id=$1",[project]);
  console.error('APPROVED_MANAGEMENT_RETRY_PREDICATES',JSON.stringify(clauses.filter((_,i)=>state?.['c'+i]!==true)));
 }
 assert.ok(expected);assert.equal(expected.scopedFailures,1);assert.equal(expected.failureLimit,2);assert.equal(expected.attemptsPreserved,1);assert.equal(expected.callsPreserved.length,3);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query("update work_projects set objective=objective||' changed' where id=$1",[project]),/An approved completion contract requires an explicit scope amendment/);});
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative("update project_organization_authority set autonomous_execution=false where project_id=$1",[project]);
 await negative("update mission_calls set provider_receipt=null where job_id=$1",[first.job.id]);
 await negative("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,usage,total_tokens}','999999') where job_id=$1",[first.job.id]);
 await negative("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,model}','\"wrong-model\"') where job_id=$1",[first.job.id]);
 await negative("update mission_calls set status='uncertain' where job_id=$1",[first.job.id]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[first.job.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{managementCommandRejection,code}','\"invalid_batch\"') where id=$1",[first.job.id]);
 await negative("update agent_missions set created_at=now()-interval '1 day' where id=$1",[first.mission.id]);
 await db.query('reset role');await db.query('set role authenticated');await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/no rows|scope|owner/i));
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,c.actor,c.chat,'management-context-preparation-v1:'+'0'.repeat(64)]),/changed after management context preflight/));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const resumed=await snapshot();
 for(const table of ['agent_missions','mission_assignments','mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_exceptions'])assert.deepEqual(resumed[table],before[table],table+' unchanged by approved-scope retry resume');
 const event=resumed.project_events.find(e=>e.event==='resume'&&e.data.recovery==='approved-management-retry');
 assert.equal(event.data.sourceStateHash,expected.sourceStateHash);assert.deepEqual(event.data.callsPreserved,expected.callsPreserved);
 const p0=before.work_projects.find(p=>p.id===project),p1=resumed.work_projects.find(p=>p.id===project);
 for(const k of ['active_mission_id','deadline','max_missions','max_cycles','token_allowance','cycles','approved_hash'])assert.deepEqual(p1[k],p0[k],k+' preserved');
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/unavailable/));
 assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s.waiting,true,'Existing scheduler consumes preserved failed-session checkpoint');
 const scheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 const second=(await one('select claim_mission_work() c')).c;
 assert.equal(second.mission.id,scheduled.missionId);assert.notEqual(second.mission.id,first.mission.id);assert.equal(second.job.attempts,1);
 const proposed=await retainedPackageFixture(db,c);
 await probe(()=>assert.rejects(()=>db.query('select project_org_decide($1,$2,$3)',[second.job.id,second.job.lease,JSON.stringify([proposed])]),/Independent technical reviewer required/));
 const ids=await paid(second),execution=ids[2],text=JSON.stringify({commands:[proposed]});
 const response={text,hash:createHash('sha256').update(text).digest('hex'),callId:execution,requestHash:'a'.repeat(64),provider:'openai',model:'gpt-5.3-codex',responseId:'synthetic-response-'+execution,requestId:'synthetic-request-'+execution,status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}],usage:{total_tokens:250}};
 const args=[second.job.id,second.job.lease,execution,'a'.repeat(64),response];
 const checkpoint=async(values=args)=>(await one('select checkpoint_mission_management_response($1,$2,$3,$4,$5) ok',values)).ok;
 for(const index of [0,1,2]){const bad=[...args];bad[index]=randomUUID();assert.equal(await checkpoint(bad),false,'Wrong identity or lease cannot retain output');}
 for(const patch of [{hash:'0'.repeat(64)},{callId:randomUUID()},{requestHash:'b'.repeat(64)},{model:'wrong-model'},{responseId:'wrong-id'},{requestId:'wrong-request'},{usage:{total_tokens:999}},{status:'incomplete'}])assert.equal(await checkpoint([...args.slice(0,4),{...response,...patch}]),false,'Settled call identity, status and usage bind paid output');
 assert.equal(await checkpoint([args[0],args[1],ids[0],args[3],response]),false,'Routing response cannot become management execution');
 for(const role of ['authenticated','anon']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>checkpoint(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 const guard=/SMART execution metadata requires authenticated preparation or checkpoint RPC/;
 await probe(()=>assert.rejects(()=>db.query("update mission_assignments set payload=payload||jsonb_build_object('managementModelCheckpoint',$2::jsonb) where id=$1",[second.job.id,{callId:execution,requestHash:args[3],response}]),guard));
 assert.equal(await checkpoint(),true);assert.equal(await checkpoint(),true,'Identical acknowledgement retry is idempotent');
 const changed={...response,text:response.text+' ',hash:createHash('sha256').update(response.text+' ').digest('hex')};
 assert.equal(await checkpoint([...args.slice(0,4),changed]),false,'A retained paid response cannot be replaced');
 const saved=(await one('select payload from mission_assignments where id=$1',[second.job.id])).payload.managementModelCheckpoint;
 assert.deepEqual(saved,{callId:execution,requestHash:args[3],response});
 await probe(()=>assert.rejects(()=>db.query("update mission_assignments set payload=payload-'managementModelCheckpoint' where id=$1",[second.job.id]),guard));
 await probe(()=>assert.rejects(()=>db.query("update mission_assignments set payload=jsonb_set(payload,'{managementModelCheckpoint,response,text}','\"forged\"') where id=$1",[second.job.id]),guard));
 const nativeRejection={detail:'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Independent technical reviewer required"}',diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[second.job.id,second.job.lease,nativeRejection])).ok,true);
 assert.equal(await checkpoint(),false,'Expired execution lease cannot write a checkpoint');
 const final=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(final.blocked,'Project management cannot achieve its objective within bounded retry authority','Second paid current-scope failure reaches unchanged two-failure bound');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:final.blocked}]);
 assert.equal((await one('select project_org_approved_management_retry($1,$2) p',[project,second.mission.id])).p,null);
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]),/milestone is blocked or expired/));
 assert.deepEqual((await one('select payload from mission_assignments where id=$1',[second.job.id])).payload.managementModelCheckpoint,saved,'Failed command validation preserves the paid response checkpoint');
 const end=await snapshot();
 assert.deepEqual(end.mission_assignments.find(j=>j.id===first.job.id),before.mission_assignments.find(j=>j.id===first.job.id));
 assert.deepEqual(end.agent_missions.find(m=>m.id===first.mission.id),before.agent_missions.find(m=>m.id===first.mission.id));
 for(const call of before.mission_calls)assert.deepEqual(end.mission_calls.find(row=>row.id===call.id),call);
 assert.equal((await one('select count(*)::int n from project_work_packages where project_id=$1',[project])).n,0);
 console.log('APPROVED_MANAGEMENT_RETRY_PASS: authenticated current-scope second decision only; unchanged two-failure bound; historical failed jobs, authority and charges retained; settled management response checkpoint and identity/receipt/lease/owner negatives');
 await assertRetainedPackageCommissioning(db,{...c,sourceClaim:second,proposed});
}
