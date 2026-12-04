import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';

export async function assertOrdinaryManagementArchiveRetry(db,c){
 const {project,one,install,probe,leaseProject,managerClaim:source}=c;
 const migration='20261204010000_ordinary_management_response_checkpoint.sql';
 const account=(await one('select to_jsonb(a) a from benchmark_budget_accounts a where developer_project_id=$1',[project])).a;
 assert.equal(account.arm,'developer');
 assert.equal((await one('select project_provider_mode($1) p',[project])).p,false);
 const packageId=(await one('select package_id from project_work_package_attempts where mission_id=$1',[source.mission.project_evidence.previousMissionId])).package_id;
 const ids=[];
 for(const [reserve,operation,tokens] of [['reserve_mission_routing_call','routing',120],['reserve_mission_routing_call','routing',90],['reserve_mission_call','execution',250]]){
  const id=randomUUID();ids.push(id);
  assert.equal((await one('select '+reserve+'($1,$2,$3,$4,1000) ok',[source.job.id,source.job.lease,id,'openai:gpt-5.3-codex'])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);
  await db.query('select finish_mission_call($1,$2,$3)',[id,tokens,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:tokens}}]);
 }
 // All fixture operations share one transaction; align receipt observation to
 // its now()-based completion clock without changing usage or call identities.
 await db.query('reset role');await db.query("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{observedAt}',to_jsonb(now())) where job_id=$1",[source.job.id]);await db.query('set role service_role');
 const execution=ids[2],text=JSON.stringify({commands:[{action:'repair_package',packageId}]}),hash=createHash('sha256').update(text).digest('hex');
 const response={text,hash,callId:execution,requestHash:'a'.repeat(64),provider:'openai',model:'gpt-5.3-codex',responseId:'synthetic-response-'+execution,requestId:'synthetic-request-'+execution,status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}],usage:{total_tokens:250}};
 const args=[source.job.id,source.job.lease,execution,response.requestHash,response];
 const checkpoint=async(values=args)=>(await one('select checkpoint_mission_management_response($1,$2,$3,$4,$5) ok',values)).ok;
 assert.equal(await checkpoint(),false,'Reproduce valid settled management output denied solely by ordinary native account');
 await probe(async()=>{
  await db.query('reset role');await install(migration);await db.query('set role service_role');
  for(const i of [0,1,2]){const bad=[...args];bad[i]=randomUUID();assert.equal(await checkpoint(bad),false);}
  for(const patch of [{hash:'0'.repeat(64)},{requestHash:'b'.repeat(64)},{usage:{total_tokens:999}},{responseId:'wrong'},{requestId:'wrong'},{provider:'wrong'},{model:'wrong'},{status:'incomplete'}])assert.equal(await checkpoint([...args.slice(0,4),{...response,...patch}]),false);
  assert.equal(await checkpoint([args[0],args[1],ids[0],args[3],response]),false,'Routing output cannot become execution output');
  for(const role of ['anon','authenticated']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>checkpoint(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
  assert.equal(await checkpoint(),true,'Ordinary native ledger does not block retaining a settled response');
  assert.equal(await checkpoint(),true,'Acknowledgement remains idempotent');
  assert.equal(await checkpoint([...args.slice(0,4),{...response,text:text+' ',hash:createHash('sha256').update(text+' ').digest('hex')}]),false,'Saved paid response cannot be replaced');
 });
 const failure={detail:'Paid management response could not be checkpointed; no retry authorized',checkpointFailed:true,specificationCheckpointError:'Provider response archival failed before settlement',managementResponse:response,diagnostic:{stage:'work',errorType:'MissionModelFailure',acceptedIssue:false}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[source.job.id,source.job.lease,failure])).ok,true);
 const old=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.equal(old.blocked,'Project management cannot achieve its objective within bounded retry authority','Earlier package-commission failures incorrectly exhaust a distinct execution decision');
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:old.blocked}]);
 const snapshot=async()=>{
  const state=await c.snapshot();
  for(const table of ['agent_tasks','project_work_packages','project_work_package_attempts','benchmark_budget_accounts','benchmark_budget_calls','benchmark_dollar_exposures','benchmark_native_spending_approvals','project_organization_native_delegations'])state[table]=(await db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text')).rows.map(r=>r.row);
  return state;
 };
 const before=await snapshot();
 await db.query('reset role');await install(migration);await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Installing the correction mutates no history or authority');
 const proof=async()=>(await one('select project_org_management_archive_retry($1,$2) p',[project,source.mission.id])).p;
 const expected=await proof();assert.ok(expected,'Exact settled archival failure has one remaining decision for its package attempt');
 assert.equal(expected.scopedFailures,1);assert.equal(expected.failureLimit,2);assert.deepEqual(expected.managementResponse,response);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await proof(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);
 await negative('update project_organization_authority set autonomous_execution=false where project_id=$1',[project]);
 await negative('update mission_calls set provider_receipt=null where id=$1',[execution]);
 await negative("update mission_calls set status='uncertain' where id=$1",[execution]);
 await negative("update mission_assignments set result=jsonb_set(result,'{managementResponse,hash}',to_jsonb(repeat('0',64))) where id=$1",[source.job.id]);
 await negative("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[source.job.id]);
 await negative('update benchmark_budget_accounts set frozen_at=now() where id=$1',[account.id]);
 await negative("update agent_missions set project_evidence=jsonb_set(project_evidence,'{previousMissionId}',to_jsonb($2::text)) where id=$1",[c.sourceClaim.mission.id,source.mission.project_evidence.previousMissionId]);
 for(const role of ['anon','authenticated']){await db.query('reset role');await db.query('set role '+role);await probe(()=>assert.rejects(()=>proof(),/permission denied/));await db.query('reset role');await db.query('set role service_role');}
 await probe(()=>assert.rejects(()=>db.query("select control_work_project($1,$2,$3,'resume')",[project,randomUUID(),c.chat]),/scope|owner|no rows/i));
 await db.query("select control_work_project($1,$2,$3,'resume')",[project,c.actor,c.chat]);
 const after=await snapshot();
 for(const table of Object.keys(before).filter(t=>!['work_projects','project_events'].includes(t)))assert.deepEqual(after[table],before[table],table+' unchanged by authenticated resume');
 for(const event of before.project_events)assert.deepEqual(after.project_events.find(e=>e.id===event.id),event);
 const receipt=after.project_events.find(e=>e.event==='resume'&&e.data.recovery==='ordinary-management-archive');
 assert.equal(receipt.data.sourceStateHash,expected.sourceStateHash);assert.deepEqual(receipt.data.managementResponse,response);
 for(const sql of ['update project_events set data=data where id=$1','delete from project_events where id=$1'])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[receipt.id]),/immutable|append-only/i);});
 const p0=before.work_projects.find(p=>p.id===project),p1=after.work_projects.find(p=>p.id===project);
 for(const key of ['active_mission_id','deadline','max_missions','max_cycles','token_allowance','cycles','failures','approved_hash'])assert.deepEqual(p1[key],p0[key],key+' preserved');
 assert.equal(await proof(),null,'Same archive failure cannot be resumed twice');
 assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s.waiting,true);
 const next=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 const claim=(await one('select claim_mission_work() c')).c;
 assert.equal(claim.mission.id,next.missionId);assert.notEqual(claim.job.id,source.job.id);
 assert.equal(claim.mission.project_evidence.previousMissionId,source.mission.project_evidence.previousMissionId);
 assert.deepEqual(claim.job.payload,{organizationNodeId:c.director.id},'Retained plain repair is not replayed or promoted into resource authority');
 await probe(async()=>{
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[claim.job.id,claim.job.lease,{detail:'Synthetic second decision failure'}])).ok,true);
  assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s.blocked,old.blocked,'Two failures for the same package attempt still exhaust the existing bound');
 });
 console.log('ORDINARY_MANAGEMENT_ARCHIVE_PASS: actual ordinary account checkpoint regression; receipt/lease/owner negatives; immutable retained paid response; same-target two-failure epoch; authenticated resume preserves all history and authority; fresh necessary resource decision only');
 return claim;
}
