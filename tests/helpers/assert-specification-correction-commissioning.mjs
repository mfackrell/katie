import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {modules} from './load-project-modules.mjs';
export async function assertSpecificationCorrectionCommissioning(db,c){
 const {project,child,one,review,compose,reviewClaim,session,leaseProject,probe,install,snapshot,readMission,adapter,rpc,candidate}=c;
 const finish=async(id,actual,operation)=>{
  await db.query('select finish_mission_call($1,$2)',[id,actual]);
  await db.query('select finish_mission_call($1,$2,$3)',[id,actual,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:actual}}]);
 };
 for(const call of (await db.query('select id,provider_receipt from mission_calls where job_id=$1',[review.id])).rows)await finish(call.id,call.id===c.reviewRouting?3047:1000,call.id===c.reviewRouting?'routing':'execution');
 const findings=['Inspect the complete final contract and preserve every required assertion.'];
 const verdict={verdict:'changes_requested',findings,summary:findings[0],checks:['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings'].map(id=>({id,passed:id!=='criterion:1',evidence:findings[0]})),clarification:null};
 assert.equal((await one("select commit_mission_work($1,$2,$3,$4,'completed',null,null) ok",[review.id,reviewClaim.job.lease,verdict,JSON.stringify([
  {key:'revision',role:'revise',agent_id:compose.agent_id,instruction:'Resolve these substantive independent findings: '+findings[0],dependencies:['review']},
  {key:'review_again',role:'review',agent_id:review.agent_id,instruction:review.instruction,dependencies:['revision']},
 ])])).ok,true);
 const before=await snapshot();
 await db.query('reset role');await install('20261203194000_deterministic_specification_correction.sql');await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Migration preserves every project row and paid review rejection');
 const jobs=(await readMission(child)).jobs,revision=jobs.find(j=>j.job_key==='revision'),again=jobs.find(j=>j.job_key==='review_again');
 assert.equal(revision.status,'queued');assert.equal(again.status,'queued');
 const begin=async(target,ceiling)=>{
  const manager=await session();
  const mission=(await one('select mission_id from mission_assignments where id=$1',[manager.job])).mission_id;
  for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(()=>assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[manager.job,manager.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic.*cannot purchase/));
  const plan=async(tokens=10000)=>(await one('select project_org_review_token_plan($1,$2,$3,$4) p',[manager.job,manager.lease,target.agent_id===compose.agent_id?c.coder.id:c.reviewer.id,tokens])).p;
  assert.equal((await plan()).availableTokens,ceiling);assert.equal(await plan(ceiling+1),null,'Existing fixed stage ceiling remains binding');
  await probe(async()=>{await db.query('reset role');await db.query("update mission_assignments set result=jsonb_set(result,'{verdict}','\"pass\"') where id=$1",[review.id]);await db.query('set role service_role');assert.equal(await plan(),null,'A passed prior review cannot authorize correction');});
  await probe(async()=>{await db.query('reset role');await db.query("update mission_assignments set attempts=1 where id=$1",[target.id]);await db.query('set role service_role');assert.equal(await plan(),null,'An already attempted target is not a fresh deterministic commission');});
  await probe(async()=>{await db.query('reset role');await db.query("update mission_calls set provider_receipt=null where job_id=$1",[review.id]);await db.query('set role service_role');assert.equal(await plan(),null,'Unauthenticated prior review cannot commission more paid work');});
  // Exercise the unchanged authenticated resume and preserve its failed attempt.
  const priorBlockIds=(await db.query("select id from project_events where project_id=$1 and event='block'",[project])).rows.map(r=>r.id);
  const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
  await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,{detail:overflow,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.'}]);
  await db.query('reset role');await db.query('update mission_assignments set attempts=1 where id=$1',[manager.job]);await db.query('set role service_role');
  const clockProof=target.id===revision.id?await (await import('./assert-blocked-specification-clock.mjs')).assertBlockedSpecificationClock(db,{...c,manager,mission,priorBlockIds}):null;
  const hash=(await one("select 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',id,status,active_mission_id,updated_at)),'UTF8')),'hex') hash from work_projects where id=$1",[project])).hash;
  await db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4)",[project,c.actor,c.chat,hash]);
  const resumed=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[manager.job])).j;
  if(clockProof){
   const receipt=(await one("select data from project_events where project_id=$1 and event='resume' and data->>'assignmentId'=$2",[project,manager.job])).data;
   const clockAfter=await snapshot();
   for(const table of ['mission_calls','project_worker_contracts','project_worker_admissions','project_organization_authority','project_organization_exceptions'])assert.deepEqual(clockAfter[table],clockProof.before[table],table+' unchanged by clock restoration');
   for(const row of clockProof.before.mission_assignments.filter(j=>j.mission_id===child))assert.deepEqual(clockAfter.mission_assignments.find(j=>j.id===row.id),row,'Every existing child assignment remains byte-for-byte unchanged');
   assert.equal(receipt.checkpointBlockEventId,clockProof.block.id);assert.equal(receipt.unusedCheckpointMilliseconds,clockProof.projected.unusedMilliseconds);
   assert.equal(receipt.previousCheckpointDeadline,clockProof.projected.previousDeadline);assert.equal(receipt.checkpointDeadline,clockProof.projected.deadline);
   const restored=(await readMission(child)).mission;assert.equal(restored.status,'running');assert.equal(restored.detail,null);assert.equal(Date.parse(restored.deadline),Date.parse(clockProof.projected.deadline));
   assert.equal((await one('select project_management_context_checkpoint_clock($1,$2,$3) value',[project,mission,child])).value,null,'Same preparation retry cannot restore time twice');
   console.log('BLOCKED_SPECIFICATION_CLOCK_PASS: exact expired checkpoint; only26unusedminutes restored; samejobs/results/charges; authenticatedexistingresume; owner/window/lease/history negatives; one-use receipt');
  }
  assert.equal(resumed.attempts,1);assert.deepEqual(resumed.payload.deterministicReviewCommissioning,{assignmentId:target.id,checkpointMissionId:child});
  const claim=(await one('select claim_mission_work() c')).c;assert.equal(claim.job.id,manager.job);assert.equal(claim.job.attempts,2);
  const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission,rpc}});
  const count=async(actual,reference)=>{const body=load('@/lib/missions/initial-review-request').initialReviewCountRequest(actual,reference.model);return{inputTokens:5000,...reference,requestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex'),checkedAt:new Date().toISOString()};};
  await load('@/lib/projects/organization').executeManagementClaim(claim,async()=>{throw Error('Correction commissioning must not purchase management inference');},count,async(body,reference)=>({inputTokens:5000,...reference,requestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex'),checkedAt:new Date().toISOString()}));
  assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[manager.job])).n,0);
  const contract=(await one('select to_jsonb(c) c from project_worker_contracts c where target_assignment=$1',[target.id])).c;
  assert.equal(contract.token_limit,ceiling);assert.equal(contract.contract.maxAssignments,1);
  assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null);
  const workerClaim=(await one('select claim_mission_work() c')).c;assert.equal(workerClaim.job.id,target.id);
  const routing=randomUUID(),execution=randomUUID();
  assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,5174) ok',[target.id,workerClaim.job.lease,routing,'openai:gpt-5.3-codex'])).ok,true);await finish(routing,1000,'routing');
  assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,1000) ok',[target.id,workerClaim.job.lease,execution,'openai:gpt-5.3-codex'])).ok,true);await finish(execution,1000,'execution');
  assert.equal((await one('select to_jsonb(j) j from mission_assignments j where id=$1',[review.id])).j.result.verdict,'changes_requested');
  assert.equal((await one('select project_evidence from agent_missions where id=$1',[mission])).project_evidence.previousMissionId,child);
  return workerClaim;
 };
 const revisionClaim=await begin(revision,40000);
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed',null,null) ok",[revision.id,revisionClaim.job.lease,candidate])).ok,true);
 const againClaim=await begin(again,24000);
 const after=await snapshot();
 for(const table of ['project_organization_authority','project_organization_exceptions'])assert.deepEqual(after[table].map(({created_at,...r})=>r),before[table].map(({created_at,...r})=>r));
 for(const id of [compose.id,review.id]){const clean=({created_at,updated_at,...r})=>r;assert.deepEqual(clean(after.mission_assignments.find(j=>j.id===id)),clean(before.mission_assignments.find(j=>j.id===id)),'Saved compose and rejected independent review remain unchanged');}
 for(const row of before.mission_calls){const clean=({created_at,provider_receipt,...value})=>({...value,provider_receipt:provider_receipt?Object.fromEntries(Object.entries(provider_receipt).filter(([key])=>key!=='observedAt')):provider_receipt});assert.deepEqual(clean(after.mission_calls.find(c=>c.id===row.id)),clean(row),'All historical call fields and receipts remain unchanged except seeded fixture chronology');}
 console.log('SPECIFICATION_CORRECTION_COMMISSIONING_PASS: existing revision/re-review chain; authenticated context resume; fixed40k/24k native grants; zero management calls; fresh independent reviewer claimed; rejected verdict and complete paid history preserved');
 await (await import('./assert-completed-specification-handoff.mjs')).assertCompletedSpecificationHandoff(db,{...c,again,againClaim,revision});
}
