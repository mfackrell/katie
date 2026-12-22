import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createUncommissionedResearchFixture} from './assert-uncommissioned-smart-claim.mjs';
import {modules} from './load-project-modules.mjs';

export async function assertWorkerResourceAdmission(db,rival){
 assertHistoricalReviewProjection();
 await db.query('reset role');
 await db.query('alter table agent_missions alter column created_at set default now()');
 const c=await createUncommissionedResearchFixture(db,{deadlineMinutes:180,reviewerTools:['analysis','repository_review','research'],reviewerTokens:46000}),{one,project,mission,plan,actor,chat}=c;
 await db.query('reset role');
 await db.query("update work_projects set status='paused' where id<>$1 and status='running'",[project]);
 await db.query("update agent_missions set status='stopped' where project_id is distinct from $1 and status='running'",[project]);
 await db.query('set role service_role');
 const pay=async(job,tokens=100)=>{
  const id=randomUUID();assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[job.id,job.lease,id,'openai:preparation-retry-fixture',tokens])).ok,true);
  await db.query('select finish_mission_call($1,$2)',[id,tokens]);
 };
 const claim=async()=> (await one('select claim_mission_work() c')).c;
 const planner=await c.session();await c.decide(planner,[{action:'authorize_assignment',assignmentId:plan.id,smart:c.contract}]);
 const planned=await claim();assert.equal(planned.job.id,plan.id);await pay(planned.job);
 const children=[{key:'sources',role:'work',agent_id:c.reviewer.agent_id,instruction:'Research primary evidence',payload:{capability:'research'},dependencies:[]},
  {key:'compose',role:'compose',agent_id:c.coder.agent_id,instruction:'Compose findings',payload:{},dependencies:['sources']},
  {key:'review',role:'review',agent_id:c.reviewer.agent_id,instruction:'Review findings',payload:{},dependencies:['compose']}];
 await db.query("select commit_mission_work($1,$2,$3,$4,'completed',null,null)",[plan.id,planned.job.lease,{text:'Paid retained plan',output:{assignments:children,deliverable:'Reviewed findings'}},JSON.stringify(children)]);
 const worker=await one("select * from mission_assignments where mission_id=$1 and job_key='sources'",[mission.id]);
 const commissioner=await c.session();
 const underfunded={...c.contract,instruction:worker.instruction,capability:'research',tokens:7000,estimate:{...c.contract.estimate,tokens:5000}};
 await c.decide(commissioner,[{action:'authorize_assignment',assignmentId:worker.id,smart:underfunded}]);
 const attempted=await claim();assert.equal(attempted.job.id,worker.id);
 await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[worker.id,attempted.job.lease,randomUUID(),'openai:preparation-retry-fixture',40000]),/SMART cumulative token authority exhausted/);
 const detail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Verified authorized management model and pricing required"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,attempted.job.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 const manager=await c.session();await pay({id:manager.job,lease:manager.lease});
 const managementDetail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Escalation outside reporting line"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,{detail:managementDetail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await db.query('reset role');
 const oldContract=await one('select * from project_worker_contracts where target_assignment=$1',[worker.id]);
 const history=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager`,[project,manager.job]);
 await db.query(readFileSync('supabase/migrations/20261130203933_worker_resource_admission.sql','utf8'));
 await db.query('set role service_role');
 const resume=(who=actor,where=chat)=>db.query("select control_work_project($1,$2,$3,'resume') p",[project,who,where]);
 await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);
 for(const sql of [
  "update work_projects set deadline=now()-interval '1 second' where id=$1",
  "update project_organization_authority set ceiling_microusd=299000000 where project_id=$1",
  "update work_projects set approved_hash='unauthorized' where id=$1",
 ]){
  await db.query('begin');await db.query('reset role');await db.query(sql,[project]);await db.query('set role service_role');
  await assert.rejects(resume(),/not eligible/);await db.query('rollback');
 }
 const resumed=(await resume()).rows[0].p;assert.equal(resumed.active_mission_id,mission.id);assert.equal(resumed.cycles,0);
 assert.deepEqual(await one('select * from project_worker_contracts where target_assignment=$1',[worker.id]),oldContract,'resume cannot amend worker resources');
 const rejectedSchedule=await c.schedule(),rejectedClaim=await claim();
 assert.equal(rejectedClaim.mission.id,rejectedSchedule.missionId);
 const rejectedCorrection={job:rejectedClaim.job.id,lease:rejectedClaim.job.lease,missionId:rejectedClaim.mission.id};
 const hash=(await one("select encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex') hash from project_worker_contracts where id=$1",[oldContract.id])).hash;
 const amended={...underfunded,tokens:25000,estimate:{...underfunded.estimate,tokens:22000}};
 // Reproduce the next production failure: a completed plan still belongs to a
 // blocked research mission. Mixing its resolution with the valid amendment
 // must roll back the entire decision and preserve the native evidence guard.
 const pendingException=(await one("select id from project_organization_exceptions where project_id=$1 and owner_id=$2 and status='open' order by created_at desc limit 1",[project,c.director.id])).id;
 const premature={action:'resolve',exceptionId:pendingException,assignmentId:plan.id,evidence:'The plan is complete'};
 await assert.rejects(c.decide(rejectedCorrection,[{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash:hash,smart:amended},premature]),/authenticated subordinate evidence/);
 assert.deepEqual(await one('select * from project_worker_contracts where id=$1',[oldContract.id]),oldContract);
 await pay({id:rejectedCorrection.job,lease:rejectedCorrection.lease});
 const evidenceDetail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Exception resolution requires authenticated subordinate evidence"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[rejectedCorrection.job,rejectedCorrection.lease,{detail:evidenceDetail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 const rejectedHistory=await one('select to_jsonb(j) job from mission_assignments j where id=$1',[rejectedCorrection.job]);
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261130221500_worker_commissioning_evidence.sql','utf8'));
 await db.query('set role service_role');
 await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);
 for(const sql of [
  "update work_projects set deadline=now()-interval '1 second' where id=$1",
  "update project_organization_authority set ceiling_microusd=299000000 where project_id=$1",
  "update work_projects set approved_hash='unauthorized' where id=$1",
 ]){
  await db.query('begin');await db.query('reset role');await db.query(sql,[project]);await db.query('set role service_role');
  await assert.rejects(resume(),/not eligible/);await db.query('rollback');
 }
 const resumedEvidence=(await resume()).rows[0].p;
 assert.equal(resumedEvidence.active_mission_id,mission.id);assert.equal(resumedEvidence.cycles,0);
 assert.deepEqual(await one('select * from project_worker_contracts where id=$1',[oldContract.id]),oldContract);
 assert.deepEqual(await one('select to_jsonb(j) job from mission_assignments j where id=$1',[rejectedCorrection.job]),rejectedHistory);
 const evidenceReceipt=await one("select * from project_events where project_id=$1 and event='resume' and data->>'recovery'='commissioned-research-evidence-recovery'",[project]);
 assert.equal(evidenceReceipt.data.sourceMissionId,rejectedCorrection.missionId);
 await db.query('reset role');
 await assert.rejects(db.query("update project_events set data='{}' where id=$1",[evidenceReceipt.id]),/append-only/i);
 await db.query('set role service_role');
 const correction=await c.session();
 const runCorrection=async(client,commands,session=correction,stage='resources',countedTokens=1000)=>{
  const adapter={from(table){
   assert.match(table,/^[a-z_]+$/);let columns='*',where=[],values=[],orders=[],single=false,range;
   const q={select(v){assert.match(v,/^[a-z_,*]+$/);columns=v;return q;},eq(k,v){values.push(v);where.push(k+'=$'+values.length);return q;},in(k,v){values.push(v);where.push(k+'=any($'+values.length+')');return q;},order(k,o){orders.push(k+(o.ascending?' asc':' desc'));return q;},range(a,b){range=[a,b];return q;},single(){single=true;return q;},then(ok,bad){
    return client.query('select '+columns+' from '+table+(where.length?' where '+where.join(' and '):'')+(orders.length?' order by '+orders.join(','):'')+(range?' limit '+(range[1]-range[0]+1)+' offset '+range[0]:''),values)
     .then(r=>{if(table==='mission_calls')for(const row of r.rows)for(const key of ['reserved_tokens','actual_tokens'])if(row[key]!==null&&row[key]!==undefined)row[key]=Number(row[key]);return {data:JSON.parse(JSON.stringify(single?r.rows[0]:r.rows)),error:null};}).then(ok,bad);
   }};return q;
  }};
  const {executeManagementClaim}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission:async id=>({mission:(await client.query('select to_jsonb(m) m from agent_missions m where id=$1',[id])).rows[0].m,jobs:(await client.query('select to_jsonb(j) j from mission_assignments j where mission_id=$1 order by created_at,id',[id])).rows.map(r=>r.j)}),rpc:async(name,args)=>{
   if(name==='project_org_review_token_plan')return (await client.query('select project_org_review_token_plan($1,$2,$3,$4) p',[args.p_job,args.p_lease,args.p_worker,args.p_tokens])).rows[0].p;
   if(name==='project_org_remaining_tokens')return Number((await client.query('select project_org_remaining_tokens($1) n',[args.p_node])).rows[0].n);
   if(name==='project_worker_unspent_commitments')return Number((await client.query('select project_worker_unspent_commitments($1,$2,$3) n',[args.p_worker,args.p_replace,args.p_tokens])).rows[0].n);
   if(name==='project_provider_mode')return false;
   if(name==='project_usage_metered')return false;
   if(name==='project_worker_request_correction')return (await client.query('select project_worker_request_correction($1) value',[args.p_target])).rows[0].value;
   // This schema predates the questions of a negative outcome: no work waits
   // for its manager and no window is reopenable, as before them.
   if(name==='project_org_attention')return [];
   if(name==='project_org_mission_reopenable')return false;
   assert.equal(name,'project_org_decide');return client.query('select project_org_decide($1,$2,$3)',[args.p_job,args.p_lease,JSON.stringify(args.p_commands)]);
  }}})('@/lib/projects/organization');
  const currentMission=(await client.query('select * from agent_missions where id=$1',[session.missionId])).rows[0];
  const currentJob=(await client.query('select * from mission_assignments where id=$1',[session.job])).rows[0];
  await executeManagementClaim(JSON.parse(JSON.stringify({mission:currentMission,job:currentJob})),async(_claim,instruction)=>{
   assert.ok(!['request','initial-review'].includes(stage),'Deterministic resource/review commissioning must not purchase management inference');
   assert.match(instruction,stage==='resources'?/CURRENT DECISION: CORRECT EXISTING WORKER RESOURCES/:/CURRENT DECISION: COMMISSION PENDING WORK/);
   assert.ok(instruction.includes(commands[0].assignmentId??worker.id));
   if(stage==='resources')assert.ok(instruction.includes(hash));
   return {text:JSON.stringify(commands)};
  },async(request,reference)=>{if(countedTokens instanceof Error)throw countedTokens;const body=modules()('@/lib/missions/initial-review-request').initialReviewCountRequest(request,reference.model);return {inputTokens:countedTokens,...reference,requestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex'),checkedAt:new Date().toISOString()};});
 };
 await assert.rejects(runCorrection(db,[{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash:hash,smart:amended},premature]),e=>e.evidence?.code==='worker_resource_stage');
 await assert.rejects(runCorrection(db,[{action:'ready'}]),e=>e.evidence?.code==='worker_resource_stage');
 const decide=(smart,client=db,expectedContractHash=hash)=>client.query('select project_org_decide($1,$2,$3)',[correction.job,correction.lease,JSON.stringify([{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash,smart}])]);
 await assert.rejects(decide(amended,db,'0'.repeat(64)),/Resource amendment/);
 for(const smart of [{...amended,instruction:'Changed technical work'},{...amended,capability:'analysis'},
  {...amended,tokens:200000},{...amended,deadline:new Date(Date.parse(c.deadline)+3600000).toISOString()}])
  await assert.rejects(decide(smart),/Resource amendment|conflicts/);
 // Both contenders use the genuine lease-bound decision; only one may commit.
 await rival.query('set role service_role');
 const commands=[{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash:hash,resources:{tokens:amended.tokens,estimatedTokens:amended.estimate.tokens,deadline:amended.deadline}}];
 const race=await Promise.allSettled([runCorrection(db,commands),runCorrection(rival,commands)]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 const changed=await one('select * from project_worker_contracts where id=$1',[oldContract.id]);
 const savedDecision=(await one('select decision from project_organization_decisions where assignment_id=$1',[correction.job])).decision;
 assert.deepEqual(savedDecision[0].smart,changed.contract,'The saved decision matches the corrected contract exactly');
 assert.equal(changed.token_limit,'25000');assert.equal(changed.id,oldContract.id);assert.equal(changed.worker_id,oldContract.worker_id);
 const retained=await one('select * from mission_assignments where id=$1',[worker.id]);
 assert.equal(retained.attempts,1);assert.equal(retained.status,'queued');assert.equal(retained.result.detail,detail);
 const events=(await db.query("select * from project_events where project_id=$1 and event='worker_resource_amended'",[project])).rows;
 assert.equal(events.length,1);assert.equal(events[0].data.priorContract.token_limit,7000);
 await db.query('reset role');
 await assert.rejects(db.query("update project_events set data='{}' where id=$1",[events[0].id]),/append-only/i);
 const after=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager`,[project,manager.job]);
 assert.deepEqual(after.authority,history.authority);assert.deepEqual(after.manager,history.manager);
 assert.deepEqual(after.calls.filter(call=>call.job_id!==rejectedCorrection.job),history.calls,'all previous charges remain immutable');
 await db.query('set role service_role');
 await c.schedule();
 const executable=await claim();assert.equal(executable.job.id,worker.id);assert.equal(executable.job.attempts,2);
 const capacity=(await one('select mission_call_capacity($1,$2) c',[worker.id,executable.job.lease])).c;
 assert.equal(capacity.remainingTokens,25000);
 await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[worker.id,executable.job.lease,randomUUID(),'openai:preparation-retry-fixture',25001]),/SMART cumulative token authority exhausted/);

 // Reproduce production's routing-only admission failure through the real
 // ledger, terminal worker commit, failed manager, pause and native resume.
 // Roll back only this isolated fixture branch so existing paid-execution
 // rejection and dependency checks below still run from their original state.
 await db.query('reset role');
 if(!(await one("select to_regprocedure('public.finish_mission_call(uuid,integer,jsonb)') receipt")).receipt)
  await db.query(readFileSync('supabase/migrations/20261128204800_ordinary_mission_provider_receipts.sql','utf8'));
 await db.query(readFileSync('supabase/migrations/20261201003000_worker_request_admission.sql','utf8'));
 await db.query('set role service_role');
 await db.query('begin');
 const routingCall=randomUUID(),routingModel='preparation-retry-fixture';
 assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,$5) ok',[worker.id,executable.job.lease,routingCall,'openai:'+routingModel,3994])).ok,true);
 await db.query('select finish_mission_call($1,$2)',[routingCall,1820]);
 await db.query('select finish_mission_call($1,$2,$3)',[routingCall,1820,{provider:'openai',model:routingModel,operation:'routing',id:'resp_fixture_routing',usage:{input_tokens:1500,output_tokens:320,total_tokens:1820}}]);
 const requestDetail='No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.';
 const remaining=21006,requested=37288;
 const denied={detail:requestDetail,diagnostic:{stage:'work',errorType:'MissionModelFailure',acceptedIssue:false},
  admissionDenied:true,admissionReason:`Model request requires ${requested} reserved tokens; ${remaining} remain in the authorized allowance.`,
  attemptedModels:['openai:distinct-execution-model'],remainingTokens:remaining,requestedTokens:requested};
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,executable.job.lease,denied]);
 const nativeCorrection=(await one('select project_worker_request_correction($1) c',[worker.id])).c;
 assert.equal(nativeCorrection.resources.tokens,45276);assert.equal(nativeCorrection.resources.estimatedTokens,37288);
 for(const patch of [{remainingTokens:21007},{requestedTokens:20000},{text:'Execution actually produced work'},{diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]){
  await db.query('savepoint invalid_request_evidence');await db.query('reset role');
  await db.query('update mission_assignments set result=result||$2::jsonb where id=$1',[worker.id,patch]);
  await db.query('set role service_role');
  assert.equal((await one('select project_worker_request_correction($1) c',[worker.id])).c,null);
  await db.query('rollback to savepoint invalid_request_evidence');
 }
 // Routing's decision model is independent of the unexecuted candidate.
 // The receipt must still prove routing: a paid execution is not amendable.
 for(const operation of ['execution',null]){
  await db.query('savepoint invalid_routing_receipt');await db.query('reset role');
  await db.query("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,operation}',$2::jsonb) where id=$1",[routingCall,JSON.stringify(operation)]);
  await db.query('set role service_role');
  assert.equal((await one('select project_worker_request_correction($1) c',[worker.id])).c,null);
  await db.query('rollback to savepoint invalid_routing_receipt');
 }
 {
 // Mission 15: cumulative contract ceilings were compared with an already
 // reduced worker balance. Reproduce that exact failure before applying DDL.
 await db.query('savepoint worker_commitment_branch');
 const requestSession=await c.session();await db.query('reset role');
 await db.query('update mission_assignments set attempts=1 where id=$1',[requestSession.job]);
 assert.equal((await one('select project_org_remaining_tokens($1) n',[c.reviewer.id])).n,'42006');
 await db.query('set role service_role');
 await db.query('savepoint old_commitment_failure');
 await assert.rejects(runCorrection(db,[],requestSession,'request'),/Resource amendment exceeds existing authority or has execution evidence/);
 await db.query('rollback to savepoint old_commitment_failure');
 const allocationDetail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Resource amendment exceeds existing authority or has execution evidence"}';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[requestSession.job,requestSession.lease,
  {detail:allocationDetail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 const allocationHistory=await one(`select
  (select to_jsonb(j) from mission_assignments j where id=$2) failed_manager,
  (select to_jsonb(j) from mission_assignments j where id=$3) worker,
  (select to_jsonb(n) from project_organization_nodes n where id=$4) worker_node,
  (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(call) order by call.id) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls`,[project,requestSession.job,worker.id,c.reviewer.id]);
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261201022000_provider_failure_checkpoint.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query(readFileSync('supabase/migrations/20261201153000_worker_commitment_accounting.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query('set role service_role');
 await db.query('savepoint allocation_wrong_owner');
 await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint allocation_wrong_owner');
 await db.query('savepoint allocation_changed_evidence');await db.query('reset role');
 await db.query("update mission_assignments set result=result||'{\"output\":\"already executed\"}'::jsonb where id=$1",[worker.id]);
 await db.query('set role service_role');await assert.rejects(resume(),/not eligible/);
 await db.query('rollback to savepoint allocation_changed_evidence');
 const allocationResume=(await resume()).rows[0].p;assert.equal(allocationResume.active_mission_id,mission.id);assert.equal(allocationResume.cycles,0);
 assert.deepEqual((await one('select to_jsonb(j) j from mission_assignments j where id=$1',[worker.id])).j,allocationHistory.worker);
 const allocationSession=await c.session();
 // New contracts use the same remaining-commitment accounting. The cumulative
 // worker ceiling still rejects even a one-token over-allocation.
 await db.query('savepoint new_commitment');await db.query('reset role');
 await db.query('set role service_role');
 const pendingReview=await one("select * from mission_assignments where mission_id=$1 and role='review'",[mission.id]);
 const reviewContract={...c.contract,instruction:pendingReview.instruction,tokens:21000,estimate:{...c.contract.estimate,tokens:500}};
 const commissionReview=smart=>c.decide(allocationSession,[{action:'authorize_assignment',assignmentId:pendingReview.id,smart}]);
 await db.query('savepoint excess_commitment');
 await assert.rejects(commissionReview({...reviewContract,tokens:21001}),/resources or execution window/);
 await db.query('rollback to savepoint excess_commitment');
 await commissionReview(reviewContract);
 assert.equal((await one('select project_worker_unspent_commitments($1) n',[c.reviewer.id])).n,'42006');
 await db.query('rollback to savepoint new_commitment');
 await runCorrection(db,[],allocationSession,'request');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=any($1)',[[requestSession.job,allocationSession.job]])).n,0);
 assert.equal((await one('select token_limit from project_worker_contracts where id=$1',[oldContract.id])).token_limit,'45276');
 assert.equal((await one('select project_worker_unspent_commitments($1) n',[c.reviewer.id])).n,'41282');
 const allocationAfter=await one(`select
  (select to_jsonb(j) from mission_assignments j where id=$2) failed_manager,
  (select to_jsonb(n) from project_organization_nodes n where id=$3) worker_node,
  (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(call) order by call.id) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls`,[project,requestSession.job,c.reviewer.id]);
 for(const key of ['failed_manager','worker_node','authority','calls'])assert.deepEqual(allocationAfter[key],allocationHistory[key]);
 await c.schedule();const allocationClaim=await claim();assert.equal(allocationClaim.job.id,worker.id);assert.equal(allocationClaim.job.attempts,3);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,allocationClaim.job.lease])).c.remainingTokens,41282);
 await db.query('rollback to savepoint worker_commitment_branch');
 console.log('WORKER_COMMITMENT_ACCOUNTING_PASS: reproduced double-counted usage; authenticated retained resume; deterministic amendment and new commissioning within cumulative ceilings; unchanged charges, worker, authority and failed manager');
 }
 const sizingScheduled=await c.schedule(),sizingClaim=await claim();assert.equal(sizingClaim.mission.id,sizingScheduled.missionId);
 const failedSizing={job:sizingClaim.job.id,lease:sizingClaim.job.lease,missionId:sizingClaim.mission.id};await pay({id:failedSizing.job,lease:failedSizing.lease});
 const sizingDetail='Correct SMART fields against the contract schema: smart.estimate.tokens.researchExecutionFloor';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[failedSizing.job,failedSizing.lease,
  {detail:sizingDetail,managementCommandRejection:{code:'smart_contract_fields',action:'authorize_assignment',smartFields:['smart.estimate.tokens.researchExecutionFloor']}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await db.query("select control_work_project($1,$2,$3,'pause','Hold unexecuted work')",[project,actor,chat]);
 const requestHistory=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) job`,[project,worker.id]);
 await db.query('savepoint foreign_resume');
 await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint foreign_resume');
 const requestResume=(await resume()).rows[0].p;assert.equal(requestResume.active_mission_id,mission.id);
 assert.deepEqual((await one('select to_jsonb(j) job from mission_assignments j where id=$1',[worker.id])).job,requestHistory.job);
 const requestSession=await c.session();
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261201153000_worker_commitment_accounting.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query('set role service_role');
 await runCorrection(db,[],requestSession,'request');
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[requestSession.job])).n,0);
 const fixedContract=await one('select * from project_worker_contracts where id=$1',[oldContract.id]);
 assert.equal(fixedContract.token_limit,'45276');assert.equal(fixedContract.target_assignment,worker.id);
 assert.equal((await one('select attempts from mission_assignments where id=$1',[worker.id])).attempts,2);
 const preserved=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls`,[project]);
 assert.deepEqual(preserved.authority,requestHistory.authority);assert.deepEqual(preserved.calls,requestHistory.calls);
 await c.schedule();const retry=await claim();assert.equal(retry.job.id,worker.id);assert.equal(retry.job.attempts,3);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,retry.job.lease])).c.remainingTokens,41282,'Prior routing stays charged');
 await db.query('savepoint replay_recovery');
 await assert.rejects(resume(),/not eligible|cannot|not paused|running|unavailable/i);await db.query('rollback to savepoint replay_recovery');
 await db.query('rollback');
 console.log('WORKER_REQUEST_ADMISSION_PASS: paid routing receipt, exact deficit, retained attempts and charges, paused authenticated recovery, deterministic correction without management inference');

 // The provider rejects before inference. First prove the scheduler preserves
 // that checkpoint without commissioning a manager. Then reproduce the older
 // manager-stranded state and recover it through authenticated owner control.
 await db.query('begin');await db.query('reset role');
 await db.query(`create table if not exists provider_health(provider_name text primary key,status text,reason text,updated_at timestamptz,blocked_until timestamptz)`);
 await db.query("delete from provider_health where provider_name='openai'");
 await db.query("insert into provider_health(provider_name,status,reason,updated_at,blocked_until) values('openai','blocked','provider billing or quota is unavailable',now()-interval '1 second',now()+interval '15 minutes')");
 await db.query('set role service_role');
 const creditCall=randomUUID();
 assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[worker.id,executable.job.lease,creditCall,'openai:preparation-retry-fixture',20000])).ok,true);
 await db.query('select finish_mission_call($1,0)',[creditCall]);
 const creditDetail='429 You have no credits remaining. Add credits to continue using the API.';
 const creditResult={detail:creditDetail,diagnostic:{stage:'work',errorType:'MissionModelFailure',acceptedIssue:false},providerFailure:true,attemptedModels:['openai:preparation-retry-fixture']};
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,executable.job.lease,creditResult]);
 const beforeProviderHold=await one('select count(*)::int n from agent_missions where project_id=$1',[project]);
 await db.query('savepoint direct_provider_hold');await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261201022000_provider_failure_checkpoint.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query('set role service_role');
 const providerHold=await c.schedule();assert.match(providerHold.blocked,/Provider unavailable.*no credits remaining/);
 assert.deepEqual(await one('select count(*)::int n from agent_missions where project_id=$1',[project]),beforeProviderHold);
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,mission.id);
 await db.query('rollback to savepoint direct_provider_hold');
 // The old scheduler bought management inference after the same provider
 // failure. Its failed decision must remain intact across the corrected resume.
 const stranded=await c.session();await pay({id:stranded.job,lease:stranded.lease});
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[stranded.job,stranded.lease,
  {detail:'Exception resolution needs an owned open exception and authenticated completed assignment evidence from the reporting subtree',managementCommandRejection:{code:'exception_evidence',action:'resolve',position:1,targets:[],priorAppointments:0}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await db.query('reset role');
 await db.query(readFileSync('supabase/migrations/20261201022000_provider_failure_checkpoint.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query('set role service_role');
 const creditHistory=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager,
  (select to_jsonb(c) from project_worker_contracts c where target_assignment=$3) contract,
  (select attempts from mission_assignments where id=$3) attempts,
  (select failures from work_projects where id=$1) failures`,[project,stranded.job,worker.id]);
 await db.query('savepoint active_cooldown');
 assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'Active billing cooldown cannot authorize a retry');
 await assert.rejects(resume(),/Only an authorized, never-executed research checkpoint stranded by bounded commissioning failure can resume/);await db.query('rollback to savepoint active_cooldown');
 await db.query('reset role');await db.query("update provider_health set blocked_until=now() where provider_name='openai'");await db.query('set role service_role');
 for(const sql of [
  "update project_organization_authority set ceiling_microusd=299000000 where project_id=$1",
  "update work_projects set deadline=now()-interval '1 second' where id=$1",
  "update mission_calls set actual_tokens=null where id=$2",
  "update mission_assignments set result=result||'{\"text\":\"Partial paid work\"}'::jsonb where id=$3",
  "update provider_health set reason='credentials are unavailable' where provider_name='openai'",
  "update project_worker_contracts set deadline=now()-interval '1 second' where target_assignment=$3",
 ]){
  await db.query('savepoint invalid_provider_recovery');await db.query('reset role');
  await db.query(sql.replaceAll('$3',"'"+worker.id+"'").replaceAll('$2',"'"+creditCall+"'"),sql.includes('$1')?[project]:[]);
  await db.query('set role service_role');
  assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false);
  await db.query('rollback to savepoint invalid_provider_recovery');
 }
 await db.query('savepoint foreign_credit_resume');await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint foreign_credit_resume');
 const creditResume=(await resume()).rows[0].p;
 assert.equal(creditResume.active_mission_id,mission.id);assert.equal(creditResume.status,'running');
 const afterCredit=await one(`select (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
  (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select to_jsonb(j) from mission_assignments j where id=$2) manager,
  (select to_jsonb(c) from project_worker_contracts c where target_assignment=$3) contract,
  (select attempts from mission_assignments where id=$3) attempts,
  (select failures from work_projects where id=$1) failures`,[project,stranded.job,worker.id]);
 assert.deepEqual(afterCredit,creditHistory);
 const providerReceipt=await one("select * from project_events where project_id=$1 and event='mission_provider_availability_recovered'",[project]);
 assert.equal(providerReceipt.data.retainedManagerMissionId,stranded.missionId);assert.equal(providerReceipt.data.availabilityVerified,false);
 assert.deepEqual(providerReceipt.data.priorResult,creditResult);
 await db.query('savepoint immutable_provider_receipt');await db.query('reset role');
 await assert.rejects(db.query("update project_events set data='{}' where id=$1",[providerReceipt.id]),/append-only/i);
 await db.query('rollback to savepoint immutable_provider_receipt');
 const afterCreditMissions=(await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n;
 assert.equal(await c.schedule(),null,'An authorized requeued provider assignment needs no management inference');
 assert.equal((await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n,afterCreditMissions);
 const creditRetry=await claim();assert.equal(creditRetry.job.id,worker.id);assert.equal(creditRetry.job.attempts,3);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,creditRetry.job.lease])).c.remainingTokens,25000,'Confirmed zero-token rejection consumes no worker tokens');
 await db.query('savepoint uncertain_provider_charge');
 const uncertainProviderCall=randomUUID();
 assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[worker.id,creditRetry.job.lease,uncertainProviderCall,'openai:preparation-retry-fixture',2000])).ok,true);
 await db.query('select finish_mission_call($1,null)',[uncertainProviderCall]);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,creditRetry.job.lease])).c.remainingTokens,23000,'Uncertain requests retain their reservation');
 await db.query('rollback to savepoint uncertain_provider_charge');
 const admittedAfterCredit=randomUUID();assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[worker.id,creditRetry.job.lease,admittedAfterCredit,'openai:preparation-retry-fixture',22000])).ok,true);
 await db.query('select finish_mission_call($1,0)',[admittedAfterCredit]);
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,creditRetry.job.lease,creditResult]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:creditDetail}]);
 assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'Persistent provider failure cannot loop');
 await db.query('rollback');
 console.log('PROVIDER_CHECKPOINT_PASS: no management inference on outage; authenticated same-worker recovery; no changed budget, contract, attempts, charges or failed manager history; uncertain usage and repeat retry rejected');

 await pay(executable.job,12000);
 assert.equal((await one('select mission_call_capacity($1,$2) c',[worker.id,executable.job.lease])).c.remainingTokens,13000);
 await db.query('begin');
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[worker.id,executable.job.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 const paidCorrection=await c.session();
 const paidHash=(await one("select encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex') hash from project_worker_contracts where id=$1",[oldContract.id])).hash;
 await db.query('savepoint paid_amendment_rejection');
 await assert.rejects(c.decide(paidCorrection,[{action:'authorize_assignment',assignmentId:worker.id,expectedContractHash:paidHash,smart:{...amended,tokens:30000}}]),/Resource amendment.*execution evidence/);
 await db.query('rollback to savepoint paid_amendment_rejection');
 assert.equal((await one('select token_limit from project_worker_contracts where id=$1',[oldContract.id])).token_limit,'25000');
 // Neither a repeated closure failure nor a paid worker can re-open this gate.
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[paidCorrection.job,paidCorrection.lease,{detail:evidenceDetail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
 await assert.rejects(resume(),/not eligible/);
 await db.query('rollback');
 // Continue this same fixture through dependency-ready composition and the
 // independent reviewer. Pending work is selected by code; the mocked model
 // supplies only its required SMART contract, never an exception resolution.
 await db.query("select commit_mission_work($1,$2,$3,'[]','completed',null,null)",[worker.id,executable.job.lease,{text:'Synthetic source findings from the retained research assignment.'}]);
 for(const role of ['compose','review']){
  const job=await one('select * from mission_assignments where mission_id=$1 and role=$2',[mission.id,role]);
  const scheduled=await c.schedule(),managerClaim=await claim();
  assert.equal(managerClaim.mission.id,scheduled.missionId);
  const session={job:managerClaim.job.id,lease:managerClaim.job.lease,missionId:managerClaim.mission.id};
  const smart={...c.contract,instruction:job.instruction,objective:role==='compose'?'Synthesize the completed research findings':'Independently verify the completed research synthesis',...(role==='compose'?{tokens:20000,estimate:{...c.contract.estimate,tokens:16000}}:{})};
  if(role==='review'){
   await db.query('begin');await db.query('reset role');
   for(const migration of ['20261201022000_provider_failure_checkpoint.sql','20261201153000_worker_commitment_accounting.sql','20261201174500_lifecycle_request_admission.sql','20261202150000_local_admission_deadline_continuity.sql','20261202152500_local_admission_watchdog_continuity.sql'])
    await db.query(readFileSync('supabase/migrations/'+migration,'utf8').replace(/^BEGIN;\n/m,'').replace(/\nCOMMIT;\s*$/,''));
   const initialReviewInstruction='Independently verify the requested outcome and supporting work. Challenge unsupported conclusions, incorrect calculations, missing material requirements and false action claims.';
   await db.query('update mission_assignments set instruction=$2 where id=$1',[job.id,initialReviewInstruction]);
   await db.query('set role service_role');
   const initialSmart={...smart,instruction:initialReviewInstruction};
   const attachExecution=async(id)=>{
    const call=await one('select id,actual_tokens from mission_calls where job_id=$1 order by created_at desc limit 1',[id]);
    const tokens=Number(call.actual_tokens);
    await db.query('select finish_mission_call($1,$2,$3)',[call.id,tokens,{provider:'openai',model:'preparation-retry-fixture',operation:'execution',id:'resp_review_fixture_'+call.id,usage:{input_tokens:tokens-20,output_tokens:20,total_tokens:tokens}}]);
   };
   const composeJob=await one("select id from mission_assignments where mission_id=$1 and role='compose'",[mission.id]);
   await attachExecution(composeJob.id);
   await pay({id:session.job,lease:session.lease});await attachExecution(session.job);
   const capacityDetail='SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';
   await db.query('savepoint native_initial_review_rejection');
   await assert.rejects(c.decide(session,[{action:'authorize_assignment',assignmentId:job.id,smart:{...initialSmart,tokens:200000,estimate:{...initialSmart.estimate,tokens:190000}}}]),/SMART.*resources or execution window/);
   await db.query('rollback to savepoint native_initial_review_rejection');
   const failedReviewCommission={detail:capacityDetail,managementCommandRejection:{code:'smart_contract_capacity',action:'authorize_assignment',reason:capacityDetail,targets:[],position:1,proposalHash:'f'.repeat(64),priorAppointments:0}};
   await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[session.job,session.lease,failedReviewCommission]);
   await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:'Project management cannot achieve its objective within bounded retry authority'}]);
   await db.query('savepoint predecessor_review_resume');await assert.rejects(resume(),/not eligible|cannot|unavailable|Only an authorized/i);await db.query('rollback to savepoint predecessor_review_resume');
   const reviewResumeSnapshot=()=>one(`select
    (select to_jsonb(j) from mission_assignments j where id=$2) manager,
    (select to_jsonb(j) from mission_assignments j where id=$3) review,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$4 and id<>$3) completed,
    (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
    (select jsonb_agg(to_jsonb(c) order by id) from project_worker_contracts c where project_id=$1) contracts,
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select jsonb_build_object('tokenAllowance',token_allowance,'maxMissions',max_missions,'maxCycles',max_cycles,'cycles',cycles,'failures',failures,'deadline',deadline,'progressSince',progress_since) from work_projects where id=$1) limits`,[project,session.job,job.id,mission.id]);
   const beforeReviewResume=await reviewResumeSnapshot();
   await db.query('reset role');
   await db.query(readFileSync('supabase/migrations/20261202160500_worker_allocation_rebalance.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
   await db.query(readFileSync('supabase/migrations/20261202161000_deterministic_review_commissioning_resume.sql','utf8').replace(/^BEGIN;\n/m,'').replace(/\nCOMMIT;\s*$/,''));
   await db.query('set role service_role');
   for(const [sql,args] of [
    ["update mission_assignments set attempts=1 where id=$1",[job.id]],
    ["update mission_assignments set result=jsonb_set(result,'{managementCommandRejection,code}','\"unrelated_failure\"'::jsonb) where id=$1",[session.job]],
    ["update mission_calls set actual_tokens=null where job_id=$1",[session.job]],
    ["update mission_assignments set result=jsonb_set(result,'{text}','\"\"'::jsonb) where id=$1",[composeJob.id]],
    ["update project_organization_authority set ceiling_microusd=299000000 where project_id=$1",[project]],
   ]){
    await db.query('savepoint invalid_initial_review_resume');await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');
    await assert.rejects(resume(),/not eligible|unavailable|Only an authorized/i,sql);
    await db.query('rollback to savepoint invalid_initial_review_resume');
   }
   await db.query('savepoint foreign_initial_review_resume');await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint foreign_initial_review_resume');
   const resumedReview=(await resume()).rows[0].p;assert.equal(resumedReview.status,'running');assert.equal(resumedReview.active_mission_id,session.missionId);
   const afterReviewResume=await reviewResumeSnapshot();
   for(const key of ['review','completed','calls','contracts','authority','limits'])assert.deepEqual(afterReviewResume[key],beforeReviewResume[key],key+' is retained by deterministic review resume');
   assert.equal(afterReviewResume.manager.attempts,beforeReviewResume.manager.attempts);assert.deepEqual(afterReviewResume.manager.result,beforeReviewResume.manager.result);
   assert.deepEqual(afterReviewResume.manager.payload.deterministicReviewCommissioning,{assignmentId:job.id,checkpointMissionId:mission.id});
   const reviewReceipt=await one("select * from project_events where project_id=$1 and event='resume' and data->>'recovery'='deterministic-review-commissioning'",[project]);
   assert.deepEqual(reviewReceipt.data.priorAssignment,beforeReviewResume.manager);assert.equal(reviewReceipt.data.additionalPaidInference,0);
   await db.query('savepoint immutable_review_resume');await db.query('reset role');await assert.rejects(db.query("update project_events set data='{}' where id=$1",[reviewReceipt.id]),/append-only/i);await db.query('rollback to savepoint immutable_review_resume');
   const reclaimed=await claim();assert.equal(reclaimed.job.id,session.job);assert.equal(reclaimed.job.attempts,beforeReviewResume.manager.attempts+1);
   for(const reserve of ['reserve_mission_call','reserve_mission_routing_call']){
    await db.query('savepoint no_review_management_inference');
    await assert.rejects(db.query('select '+reserve+'($1,$2,$3,$4,$5)',[session.job,reclaimed.job.lease,randomUUID(),'openai:preparation-retry-fixture',100]),/Deterministic reviewer commissioning cannot purchase inference/);
    await db.query('rollback to savepoint no_review_management_inference');
   }
   await db.query('savepoint immutable_no_inference_guard');await db.query('reset role');
   await db.query("update mission_assignments set payload=payload-'deterministicReviewCommissioning' where id=$1",[session.job]);
   await db.query('set role service_role');
   await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[session.job,reclaimed.job.lease,randomUUID(),'openai:preparation-retry-fixture',100]),/Deterministic reviewer commissioning cannot purchase inference/);
   await db.query('rollback to savepoint immutable_no_inference_guard');
   for(const counted of [new Error('Authenticated provider count unavailable'),1000000000]){
    await db.query('savepoint invalid_initial_review_sizing');
    await assert.rejects(runCorrection(db,[],{...session,lease:reclaimed.job.lease},'initial-review',counted),e=>e.evidence?.code==='initial_review_capacity'&&
     (counted instanceof Error?/Authenticated provider count unavailable/:/needs|fit|capacity|allowance|allocation/i).test(e.message)&&!/permission denied|does not exist|syntax error/i.test(e.message));
    await db.query('rollback to savepoint invalid_initial_review_sizing');
    assert.equal((await one('select count(*)::int n from project_worker_contracts where target_assignment=$1',[job.id])).n,0);
    assert.deepEqual((await reviewResumeSnapshot()).calls,beforeReviewResume.calls);
   }
   const allocationBefore=(await db.query('select to_jsonb(n) n from project_organization_nodes n where project_id=$1 order by id',[project])).rows.map(r=>r.n);
   const allocationPlan=(await one('select project_org_review_token_plan($1,$2,$3,$4) p',[session.job,reclaimed.job.lease,c.reviewer.id,35356])).p;
   assert.ok(allocationPlan?.commands.length>=2);assert.ok(allocationPlan.availableTokens>=35356);
   assert.equal((await one('select project_org_review_token_plan($1,$2,$3,$4) p',[session.job,reclaimed.job.lease,randomUUID(),35356])).p,null);
   const allocationCommand=allocationPlan.commands[0];
   for(const command of [
    {...allocationCommand,expectedTokens:allocationCommand.expectedTokens+1},
    {...allocationCommand,tokens:1},
    {...allocationCommand,tokens:1000000000},
    {...allocationCommand,tools:['analysis']},
    {...allocationCommand,nodeId:randomUUID()},
   ]){
    await db.query('savepoint invalid_review_allocation');
    await assert.rejects(c.decide({...session,lease:reclaimed.job.lease},[command]),/amendment|allocation|subordinate|authority/i);
    await db.query('rollback to savepoint invalid_review_allocation');
   }
   await db.query('savepoint unsettled_review_allocation');await db.query('reset role');
   await db.query('update mission_calls set actual_tokens=null where job_id=$1',[session.job]);await db.query('set role service_role');
   await assert.rejects(c.decide({...session,lease:reclaimed.job.lease},allocationPlan.commands),/settled|authority|usage/i);
   await db.query('rollback to savepoint unsettled_review_allocation');
   await runCorrection(db,[],{...session,lease:reclaimed.job.lease},'initial-review',25000);
   const allocationEvents=(await db.query("select * from project_events where project_id=$1 and event='worker_allocation_rebalanced' order by id",[project])).rows;
   assert.equal(allocationEvents.length,allocationPlan.commands.length);
   for(const event of allocationEvents){
    assert.deepEqual(event.data.priorGrant,allocationBefore.find(n=>n.id===event.data.nodeId));
    assert.equal(event.data.grant.token_limit,(await one('select token_limit from project_organization_nodes where id=$1',[event.data.nodeId])).token_limit*1);
   }
   const allocationAfter=await reviewResumeSnapshot();
   for(const key of ['calls','authority','limits','completed'])assert.deepEqual(allocationAfter[key],beforeReviewResume[key],key+' remains unchanged by reallocation');
   assert.deepEqual(allocationAfter.contracts.filter(c=>c.target_assignment!==job.id),beforeReviewResume.contracts);
   await db.query('savepoint immutable_review_allocation');await db.query('reset role');
   await assert.rejects(db.query("update project_events set data='{}' where id=$1",[allocationEvents[0].id]),/append-only/i);
   await db.query('rollback to savepoint immutable_review_allocation');
   await db.query('savepoint forged_review_allocation');await db.query('reset role');
   await db.query('grant update(token_limit) on project_organization_nodes to service_role');
   await db.query("insert into project_events(project_id,event,data) select $1,'worker_allocation_rebalanced',jsonb_build_object('nodeId',n.id,'parentId',n.parent_id,'decisionId',$3::uuid,'assignmentId',$4::uuid,'transactionId',txid_current(),'priorGrant',to_jsonb(n),'grant',jsonb_set(to_jsonb(n),'{token_limit}',to_jsonb(n.token_limit+1))) from project_organization_nodes n where id=$2",[project,c.reviewer.id,allocationEvents[0].data.decisionId,session.job]);
   await db.query('set role service_role');
   await assert.rejects(db.query('update project_organization_nodes set token_limit=token_limit+1 where id=$1',[c.reviewer.id]),/exact authenticated immutable receipt/);
   await db.query('rollback to savepoint forged_review_allocation');
   console.log('WORKER_ALLOCATION_REBALANCE_PASS: exact leased token-only batch; historical contracts/charges and owner limits preserved; stale/floor/excess/extra-field/foreign/unsettled/forged commands rejected');
   assert.equal(await c.schedule(),null);
   const independentReview=(await claim()).job;assert.equal(independentReview.id,job.id);assert.equal(independentReview.agent_id,c.reviewer.agent_id);
   await assertDelegatedMissionCapacity(db,c,independentReview);
   await assertResearchOwnerResourceRenewal(db,c,independentReview);
   assert.deepEqual((await reviewResumeSnapshot()).calls,beforeReviewResume.calls,'No new management inference was charged');
   await db.query('rollback');
   console.log('DETERMINISTIC_INITIAL_REVIEW_RESUME_PASS: real paid capacity failure; authenticated same-coordinator resume; no paid management calls; unchanged evidence/budgets; native independent review claim');
  }
  if(role==='review'){
   // Keep the existing measured-deficit regression's deliberately small native
   // contract. The branch above tests the new deterministic initial sizing.
   await c.decide(session,[{action:'authorize_assignment',assignmentId:job.id,smart}]);
  }else{
   await assert.rejects(runCorrection(db,[{action:'authorize_assignment',assignmentId:job.id,smart},premature],session,'pending'),e=>e.evidence?.code==='worker_resource_stage');
   await runCorrection(db,[{action:'authorize_assignment',assignmentId:job.id,smart}],session,'pending');
  }
  assert.equal(await c.schedule(),null,'An already commissioned dependency-ready worker needs no further management inference');
  const next=await claim();assert.equal(next.job.id,job.id);assert.equal(next.job.attempts,1);
  // Composition's real production failure: a settled routing receipt followed
  // by an atomic SMART refusal incorrectly reported as a provider outage.
  // Keep this branch isolated; the established composition/review flow below
  // continues from its original claim after all new positive/negative checks.
  await db.query('begin');await db.query('reset role');
  for(const migration of ['20261201022000_provider_failure_checkpoint.sql','20261201153000_worker_commitment_accounting.sql'])
   await db.query(readFileSync('supabase/migrations/'+migration,'utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
  await db.query('set role service_role');
  const routeCharge=role==='compose'?4717:100;
  const route=async(active)=>{
   const id=randomUUID();
   assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,$5) ok',[job.id,active.lease,id,'openai:preparation-retry-fixture',routeCharge])).ok,true);
   await db.query('select finish_mission_call($1,$2)',[id,50]);
   await db.query('select finish_mission_call($1,$2,$3)',[id,50,{provider:'openai',model:'preparation-retry-fixture',operation:'routing',id:'resp_lifecycle_'+id,usage:{input_tokens:40,output_tokens:10,total_tokens:50}}]);
   return id;
  };
  let active=next.job;
  const routingId=await route(active);
  if(role==='compose'){
   const localDetail='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}';
   const localFailure={detail:localDetail,diagnostic:{stage:role,errorType:'MissionModelFailure',acceptedIssue:false},attemptedModels:['openai:preparation-retry-fixture'],providerFailure:true};
   await db.query('savepoint native_atomic_refusal');
   await assert.rejects(db.query('select reserve_mission_call($1,$2,$3,$4,$5)',[job.id,active.lease,randomUUID(),'openai:preparation-retry-fixture',20000]),/SMART cumulative token authority exhausted/);
   await db.query('rollback to savepoint native_atomic_refusal');
   await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[job.id,active.lease,localFailure]);
   const held=await c.schedule();assert.match(held.blocked,/Provider unavailable.*SMART cumulative/);
   await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:held.blocked}]);
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'Old recovery cannot classify local SMART refusal');
   const beforeLocal=await one(`select
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select to_jsonb(c) from project_worker_contracts c where target_assignment=$2) contract,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2) calls,
    (select attempts from mission_assignments where id=$2) attempts`,[project,job.id]);
   await db.query('reset role');
   await db.query(readFileSync('supabase/migrations/20261201174500_lifecycle_request_admission.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
   await db.query('set role service_role');
   // Production retained a proven local SMART refusal while its subordinate
   // deadline expired during infrastructure repair. The owner/parent windows
   // are still live; recover only this same routing-only assignment.
   const expireLocal=async()=>{
    await db.query('reset role');
    await db.query("update agent_missions set deadline=now()-interval '1 hour' where id=$1",[mission.id]);
    await db.query("update project_worker_contracts set deadline=now()-interval '1 hour',contract=jsonb_set(contract,'{deadline}',to_jsonb(now()-interval '1 hour')) where target_assignment=$1",[job.id]);
    await db.query('set role service_role');
   };
   await db.query('savepoint expired_predecessor');await expireLocal();
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'PR1216 predecessor rejects the actual expired-subordinate checkpoint');
   await db.query('rollback to savepoint expired_predecessor');
   await db.query('reset role');
   const recoveryAcl=(await one("select proacl from pg_proc where oid='recover_mission_credit_failure(uuid)'::regprocedure")).proacl;
   const contractAcl=(await one("select relacl from pg_class where oid='project_worker_contracts'::regclass")).relacl;
   await db.query(readFileSync('supabase/migrations/20261202150000_local_admission_deadline_continuity.sql','utf8').replace(/^BEGIN;\n/m,'').replace(/\nCOMMIT;\s*$/,''));
   assert.deepEqual((await one("select proacl from pg_proc where oid='recover_mission_credit_failure(uuid)'::regprocedure")).proacl,recoveryAcl);
   assert.deepEqual((await one("select relacl from pg_class where oid='project_worker_contracts'::regclass")).relacl,contractAcl);
   const recoverySecurity=await one(`select prosecdef,proconfig,
    has_function_privilege('anon','recover_mission_credit_failure(uuid)','EXECUTE') anon_execute,
    has_function_privilege('authenticated','recover_mission_credit_failure(uuid)','EXECUTE') authenticated_execute,
    has_function_privilege('service_role','recover_mission_credit_failure(uuid)','EXECUTE') service_execute,
    has_table_privilege('service_role','project_worker_contracts','SELECT') contract_read,
    has_table_privilege('service_role','project_worker_contracts','INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') contract_write
    from pg_proc where oid='recover_mission_credit_failure(uuid)'::regprocedure`);
   assert.deepEqual(recoverySecurity,{prosecdef:true,proconfig:['search_path=public, pg_temp'],anon_execute:false,authenticated_execute:false,service_execute:true,contract_read:true,contract_write:false});
   await db.query('set role service_role');
   await db.query('savepoint expired_mission_only');await db.query('reset role');
   await db.query("update agent_missions set deadline=now()-interval '1 hour' where id=$1",[mission.id]);
   const liveContract=(await one('select to_jsonb(c) c from project_worker_contracts c where target_assignment=$1',[job.id])).c;
   await db.query('set role service_role');await resume();
   assert.deepEqual((await one('select to_jsonb(c) c from project_worker_contracts c where target_assignment=$1',[job.id])).c,liveContract,'A still-live SMART contract is not rewritten for enclosing mission expiry');
   assert.equal((await one('select deadline from agent_missions where id=$1',[mission.id])).deadline.getTime(),Date.parse(liveContract.deadline));
   await db.query('rollback to savepoint expired_mission_only');
   await db.query('savepoint expired_local_case');await expireLocal();
   for(const [sql,args] of [
    ["update work_projects set deadline=now()-interval '1 second' where id=$1",[project]],
    ["update project_organization_nodes set deadline=now()-interval '1 second' where id=$1",[c.coder.id]],
    ["update project_organization_nodes set deadline=now()-interval '1 second' where id=$1",[c.director.id]],
    ["update project_organization_nodes set deadline=now()+interval '30 seconds' where id=$1",[c.coder.id]],
    ["update mission_assignments set detail='No connected provider supports the required bounded orchestration tools',result=jsonb_set(result,'{detail}','\"No connected provider supports the required bounded orchestration tools\"'::jsonb) where id=$1",[job.id]],
    ["update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,operation}','\"execution\"'::jsonb) where job_id=$1",[job.id]],
    ["update mission_calls set actual_tokens=null where job_id=$1",[job.id]],
   ]){
    await db.query('savepoint expired_denial');await db.query('reset role');
    // Transplant only the synthetic past/short parent window, then restore the
    // immutable hierarchy guard before calling the real service-role recovery.
    const parentWindow=sql.startsWith('update project_organization_nodes');
    if(parentWindow)await db.query('alter table project_organization_nodes disable trigger project_org_immutable');
    await db.query(sql,args);
    if(parentWindow)await db.query('alter table project_organization_nodes enable trigger project_org_immutable');
    assert.equal((await one("select tgenabled from pg_trigger where tgrelid='project_organization_nodes'::regclass and tgname='project_org_immutable'")).tgenabled,'O');
    await db.query('set role service_role');
    assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,sql);
    await db.query('rollback to savepoint expired_denial');
   }
   const retained=await one(`select
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select to_jsonb(c) from project_worker_contracts c where target_assignment=$2) contract,
    (select to_jsonb(m) from agent_missions m where id=$3) mission,
    (select jsonb_build_object('deadline',deadline,'maxMissions',max_missions,'tokenAllowance',token_allowance,'maxCycles',max_cycles,'cycles',cycles) from work_projects where id=$1) limits,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2) calls,
    (select attempts from mission_assignments where id=$2) attempts,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$3 and status='completed') completed,
    (select jsonb_agg(to_jsonb(c) order by id) from project_worker_contracts c where project_id=$1 and target_assignment<>$2) siblings,
    (select least(p.deadline,w.deadline,n.deadline) from work_projects p,project_organization_nodes w,project_organization_nodes n where p.id=$1 and w.id=$4 and n.id=$5) upper_bound`,[project,job.id,mission.id,c.coder.id,c.director.id]);
   const expiredResume=(await resume()).rows[0].p;
   assert.equal(expiredResume.status,'running');assert.equal(expiredResume.active_mission_id,mission.id);
   const expiredAfter=await one(`select
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select to_jsonb(c) from project_worker_contracts c where target_assignment=$2) contract,
    (select to_jsonb(m) from agent_missions m where id=$3) mission,
    (select jsonb_build_object('deadline',deadline,'maxMissions',max_missions,'tokenAllowance',token_allowance,'maxCycles',max_cycles,'cycles',cycles) from work_projects where id=$1) limits,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2) calls,
    (select attempts from mission_assignments where id=$2) attempts,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$3 and status='completed') completed,
    (select jsonb_agg(to_jsonb(c) order by id) from project_worker_contracts c where project_id=$1 and target_assignment<>$2) siblings`,[project,job.id,mission.id]);
   for(const key of ['authority','calls','attempts','completed','siblings','limits'])assert.deepEqual(expiredAfter[key],retained[key],key+' is preserved');
   const withoutDeadline=row=>{const {deadline,contract,...rest}=row;const {deadline:smartDeadline,...smartRest}=contract;return {...rest,contract:smartRest};};
   assert.deepEqual(withoutDeadline(expiredAfter.contract),withoutDeadline(retained.contract));
   assert.equal(Date.parse(expiredAfter.contract.deadline),retained.upper_bound.getTime());
   assert.equal(Date.parse(expiredAfter.contract.contract.deadline),retained.upper_bound.getTime());
   assert.equal(Date.parse(expiredAfter.mission.deadline),retained.upper_bound.getTime());
   for(const key of ['actual_tokens','reserved_tokens','calls','max_calls','token_allowance'])assert.equal(expiredAfter.mission[key],retained.mission[key],key+' is never reset');
   const expiredReceipt=(await one("select data from project_events where project_id=$1 and event='mission_provider_availability_recovered' and data->>'jobId'=$2",[project,job.id])).data;
   assert.deepEqual(expiredReceipt.localAdmissionDeadlineContinuity.priorContract,retained.contract);
   assert.deepEqual(expiredReceipt.localAdmissionDeadlineContinuity.priorMission,retained.mission);
   assert.equal(expiredReceipt.localAdmissionDeadlineContinuity.source,'existing-parent-execution-windows');
   // Production resumed this same checkpoint, but the unchanged artifact clock
   // immediately triggered the watchdog before its retained worker could run.
   await db.query('savepoint local_watchdog');
   const watchdogWait=async()=>{
    assert.equal((await one("select finish_work_project($1,$2,'wait','{}') ok",[project,await c.leaseProject()])).ok,true);
    return one('select status,detail,progress_since from work_projects where id=$1',[project]);
   };
   assert.equal((await watchdogWait()).status,'running');
   await db.query('reset role');
   await db.query("update work_projects set progress_since=now()-interval '1 day' where id=$1",[project]);
   await db.query('set role service_role');
   const watchdogHistory=await one(`select
    (select progress_since from work_projects where id=$1) progress_since,
    (select to_jsonb(e) from project_events e where project_id=$1 and event='mission_provider_availability_recovered' and data->>'jobId'=$2::text) receipt,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$3) assignments,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2::uuid) calls,
    (select jsonb_build_object('tokenAllowance',token_allowance,'maxMissions',max_missions,'maxCycles',max_cycles,'cycles',cycles,'failures',failures,'deadline',deadline) from work_projects where id=$1) limits`,[project,job.id,mission.id]);
   await db.query('savepoint prior_watchdog');
   const prematureBlock=await watchdogWait();assert.equal(prematureBlock.status,'blocked');assert.match(prematureBlock.detail,/00:45:00/);
   await db.query('rollback to savepoint prior_watchdog');
   await db.query('reset role');
   const watchdogAcl=(await one("select proacl from pg_proc where oid='finish_work_project(uuid,uuid,text,jsonb)'::regprocedure")).proacl;
   await db.query(readFileSync('supabase/migrations/20261202152500_local_admission_watchdog_continuity.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
   assert.deepEqual((await one("select proacl from pg_proc where oid='finish_work_project(uuid,uuid,text,jsonb)'::regprocedure")).proacl,watchdogAcl);
   await db.query('set role service_role');
   for(let poll=0;poll<2;poll++){
    const waiting=await watchdogWait();assert.equal(waiting.status,'running');assert.deepEqual(waiting.progress_since,watchdogHistory.progress_since);
   }
   await db.query('savepoint immutable_watchdog_receipt');await db.query('reset role');
   await assert.rejects(db.query("update project_events set created_at=now() where id=$1",[watchdogHistory.receipt.id]),/append-only/i);
   await db.query('rollback to savepoint immutable_watchdog_receipt');
   for(const [name,change] of [
    ['old',"created_at=now()-interval '46 minutes'"],
    ['foreign-mission',"data=jsonb_set(data,'{missionId}',to_jsonb(gen_random_uuid()::text))"],
    ['foreign-job',"data=jsonb_set(data,'{jobId}',to_jsonb(gen_random_uuid()::text))"],
    ['false-flag',"data=jsonb_set(data,'{localAdmissionRecovery}','false'::jsonb)"],
    ['string-flag',"data=jsonb_set(data,'{localAdmissionRecovery}','\"true\"'::jsonb)"],
   ]){
    await db.query('savepoint invalid_watchdog_receipt');await db.query('reset role');
    // Synthetic checkpoint only: restore the append-only guard before the RPC.
    await db.query('alter table project_events disable trigger project_provider_availability_recovery_immutable');
    await db.query('update project_events set '+change+' where id=$1',[watchdogHistory.receipt.id]);
    await db.query('alter table project_events enable trigger project_provider_availability_recovery_immutable');
    assert.equal((await one("select tgenabled from pg_trigger where tgrelid='project_events'::regclass and tgname='project_provider_availability_recovery_immutable'")).tgenabled,'O');
    await db.query('set role service_role');
    const blocked=await watchdogWait();assert.equal(blocked.status,'blocked',name);assert.match(blocked.detail,/00:45:00/);
    if(name==='old'){
     const fixedReceipt=(await one('select to_jsonb(e) e from project_events e where id=$1',[watchdogHistory.receipt.id])).e;
     for(let retry=0;retry<2;retry++){
      assert.equal((await resume()).rows[0].p.status,'running');
      assert.equal((await watchdogWait()).status,'blocked','An ordinary blocked resume cannot refresh the expired recovery interval');
      assert.deepEqual((await one('select to_jsonb(e) e from project_events e where id=$1',[watchdogHistory.receipt.id])).e,fixedReceipt);
     }
    }
    await db.query('rollback to savepoint invalid_watchdog_receipt');
   }
   const watchdogAfter=await one(`select
    (select progress_since from work_projects where id=$1) progress_since,
    (select to_jsonb(e) from project_events e where project_id=$1 and event='mission_provider_availability_recovered' and data->>'jobId'=$2::text) receipt,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$3) assignments,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2::uuid) calls,
    (select jsonb_build_object('tokenAllowance',token_allowance,'maxMissions',max_missions,'maxCycles',max_cycles,'cycles',cycles,'failures',failures,'deadline',deadline) from work_projects where id=$1) limits`,[project,job.id,mission.id]);
   assert.deepEqual(watchdogAfter,watchdogHistory,'Watchdog continuity preserves the immutable receipt, progress clock, attempts, charges and limits');
   await db.query('rollback to savepoint local_watchdog');
   console.log('LOCAL_ADMISSION_WATCHDOG_CONTINUITY_PASS: prior false block reproduced; one immutable 45-minute interval; no repeated-resume extension; old/foreign/false receipts rejected; history and limits unchanged');
   await db.query('savepoint unpaid_watchdog_lease');
   assert.equal((await watchdogWait()).status,'running');
   await db.query('reset role');
   await db.query("update work_projects set progress_since=now()-interval '1 day' where id=$1",[project]);
   // The real charges precede the recovery by a day. Represent that ordering
   // inside this single-transaction fixture, without changing any usage values.
   await db.query("update mission_calls set created_at=now()-interval '2 minutes' where job_id in (select j.id from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1)",[project]);
   await db.query('alter table project_events disable trigger project_provider_availability_recovery_immutable');
   await db.query("update project_events set created_at=now()-interval '1 minute' where id=$1",[watchdogHistory.receipt.id]);
   await db.query('alter table project_events enable trigger project_provider_availability_recovery_immutable');
   assert.equal((await one("select tgenabled from pg_trigger where tgrelid='project_events'::regclass and tgname='project_provider_availability_recovery_immutable'")).tgenabled,'O');
   await db.query('set role service_role');
   const strandedClaim=(await claim()).job;assert.equal(strandedClaim.id,job.id);assert.equal(strandedClaim.attempts,retained.attempts+1);
   assert.equal((await watchdogWait()).status,'blocked');
   await db.query('reset role');await db.query("update mission_assignments set lease_until=now()-interval '1 second' where id=$1",[job.id]);await db.query('set role service_role');
   await claim();
   const failedLease=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[job.id])).j;
   assert.equal(failedLease.status,'failed');assert.equal(failedLease.detail,'Worker lease expired; prior model-call reservation remains charged.');assert.equal(failedLease.attempts,2);
   assert.equal((await one('select detail from agent_missions where id=$1',[mission.id])).detail,'An assignment exhausted recovery attempts.');
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'The predecessor strands the unpaid expired lease after consuming the original recovery');
   const unpaidSnapshot=()=>one(`select
    (select to_jsonb(e) from project_events e where id=$4) receipt,
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select to_jsonb(c) from project_worker_contracts c where target_assignment=$2) contract,
    (select jsonb_agg(to_jsonb(c) order by c.id) from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
    (select jsonb_agg(to_jsonb(j) order by id) from mission_assignments j where mission_id=$3 and id<>$2) siblings,
    (select jsonb_build_object('tokenAllowance',token_allowance,'maxMissions',max_missions,'maxCycles',max_cycles,'cycles',cycles,'failures',failures,'deadline',deadline,'progressSince',progress_since) from work_projects where id=$1) limits,
    (select jsonb_build_object('tokenAllowance',token_allowance,'actualTokens',actual_tokens,'reservedTokens',reserved_tokens,'calls',calls,'maxCalls',max_calls,'deadline',deadline) from agent_missions where id=$3) mission_limits`,[project,job.id,mission.id,watchdogHistory.receipt.id]);
   const unpaidBefore=await unpaidSnapshot();
   await db.query('reset role');
   await db.query(readFileSync('supabase/migrations/20261202152500_local_admission_watchdog_continuity.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
   await db.query('set role service_role');
   for(const sql of [
    "update mission_assignments set attempts=attempts+1 where id=$1",
    "update mission_assignments set result=result||'{\"partialText\":\"paid execution\"}'::jsonb where id=$1",
    "update mission_calls set created_at=now() where job_id=$1",
    "update project_worker_contracts set deadline=now()-interval '1 second' where target_assignment=$1",
   ]){
    await db.query('savepoint invalid_unpaid_continuation');await db.query('reset role');await db.query(sql,[job.id]);await db.query('set role service_role');
    assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,sql);
    await db.query('rollback to savepoint invalid_unpaid_continuation');
   }
   await db.query('savepoint foreign_unpaid_resume');await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint foreign_unpaid_resume');
   const unpaidResume=(await resume()).rows[0].p;assert.equal(unpaidResume.status,'running');assert.equal(unpaidResume.active_mission_id,mission.id);
   assert.deepEqual(await unpaidSnapshot(),unpaidBefore,'Unpaid lease continuation preserves original receipt, attempts, charges, limits and sibling artifacts');
   const requeued=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[job.id])).j;
   assert.equal(requeued.status,'queued');assert.equal(requeued.attempts,failedLease.attempts);assert.deepEqual(requeued.result,failedLease.result);
   const continuation=(await one("select * from project_events where project_id=$1 and event='mission_local_admission_watchdog_continued'",[project]));
   assert.equal(continuation.data.recoveryEventId,unpaidBefore.receipt.id);assert.deepEqual(continuation.data.priorAssignment,failedLease);
   assert.equal(Date.parse(continuation.data.recoveryCreatedAt),Date.parse(unpaidBefore.receipt.created_at));
   await db.query('savepoint immutable_unpaid_continuation');await db.query('reset role');
   await assert.rejects(db.query("update project_events set data='{}' where id=$1",[continuation.id]),/append-only/i);
   await db.query('rollback to savepoint immutable_unpaid_continuation');
   await db.query('savepoint repeated_unpaid_continuation');await db.query('reset role');
   await db.query("update mission_assignments set status='failed',detail=$2 where id=$1",[job.id,failedLease.detail]);
   await db.query("update agent_missions set status='blocked',detail='An assignment exhausted recovery attempts.' where id=$1",[mission.id]);
   await db.query("update work_projects set status='blocked',detail=(select data->>'detail' from project_events where id=$2) where id=$1",[project,continuation.data.watchdogBlockEventId]);
   await db.query('set role service_role');
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'An already completed watchdog continuation cannot replay');
   await db.query('rollback to savepoint repeated_unpaid_continuation');
   await db.query('savepoint continuation_does_not_refresh_clock');await db.query('reset role');
   await db.query('alter table project_events disable trigger project_provider_availability_recovery_immutable');
   await db.query("update project_events set created_at=now()-interval '46 minutes' where id=$1",[unpaidBefore.receipt.id]);
   await db.query('alter table project_events enable trigger project_provider_availability_recovery_immutable');
   await db.query('set role service_role');assert.equal((await watchdogWait()).status,'blocked','The new completion receipt cannot create another watchdog interval');
   await db.query('rollback to savepoint continuation_does_not_refresh_clock');
   assert.equal((await watchdogWait()).status,'running');assert.equal(await c.schedule(),null);
   const executableContinuation=(await claim()).job;assert.equal(executableContinuation.id,job.id);assert.equal(executableContinuation.attempts,failedLease.attempts+1);
   await db.query('rollback to savepoint unpaid_watchdog_lease');
   console.log('LOCAL_ADMISSION_UNPAID_WATCHDOG_LEASE_PASS: native watchdog/claim/lease expiry reproduced; owner-scoped same-job continuation; attempts, charges and authority preserved; paid/foreign/replay denied; original clock retained');
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'Deadline continuity remains one-shot');
   assert.equal(await c.schedule(),null);
   const continued=(await claim()).job;assert.equal(continued.id,job.id);assert.equal(continued.attempts,retained.attempts+1);
   await db.query('rollback to savepoint expired_local_case');
   console.log('LOCAL_ADMISSION_DEADLINE_CONTINUITY_PASS: bounded parent windows, authenticated owner, unchanged completed work/budgets/receipts and denied expired authority/provider/paid/uncertain evidence');
   for(const sql of [
    "update mission_assignments set result=result||'{\"partialText\":\"paid output\"}'::jsonb where id=$1",
    "update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,operation}','\"execution\"'::jsonb) where job_id=$1",
    "update mission_calls set actual_tokens=null where job_id=$1",
   ]){
    await db.query('savepoint invalid_local_recovery');await db.query('reset role');await db.query(sql,[job.id]);await db.query('set role service_role');
    assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false);
    await db.query('rollback to savepoint invalid_local_recovery');
   }
   await db.query('savepoint foreign_local_resume');await assert.rejects(resume(randomUUID()),/unavailable|no rows|scope/i);await db.query('rollback to savepoint foreign_local_resume');
   const localResume=(await resume()).rows[0].p;assert.equal(localResume.active_mission_id,mission.id);assert.equal(localResume.status,'running');
   const afterLocal=await one(`select
    (select to_jsonb(a) from project_organization_authority a where project_id=$1) authority,
    (select to_jsonb(c) from project_worker_contracts c where target_assignment=$2) contract,
    (select jsonb_agg(to_jsonb(c) order by id) from mission_calls c where job_id=$2) calls,
    (select attempts from mission_assignments where id=$2) attempts`,[project,job.id]);
   assert.deepEqual(afterLocal,beforeLocal);
   const receipt=await one("select data from project_events where project_id=$1 and event='mission_provider_availability_recovered' and data->>'jobId'=$2",[project,job.id]);
   assert.equal(receipt.data.localAdmissionRecovery,true);assert.deepEqual(receipt.data.priorResult,localFailure);
   assert.equal(await c.schedule(),null);active=(await claim()).job;assert.equal(active.id,job.id);assert.equal(active.attempts,2);
   await route(active);
   await db.query('savepoint local_recovery_replay');
   await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[job.id,active.lease,localFailure]);
   await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail:held.blocked}]);
   assert.equal((await one('select recover_mission_credit_failure($1) ok',[project])).ok,false,'Local recovery is one-shot');
   await db.query('rollback to savepoint local_recovery_replay');
  }else{
   await db.query('reset role');
   await db.query(readFileSync('supabase/migrations/20261201174500_lifecycle_request_admission.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
   await db.query('set role service_role');
  }
  const remaining=(await one('select mission_call_capacity($1,$2) c',[job.id,active.lease])).c.remainingTokens;
  const requested=role==='compose'?20000:6000;
  const measured={detail:requestDetail,diagnostic:{stage:role,errorType:'MissionModelFailure',acceptedIssue:false},admissionDenied:true,
   admissionReason:`Model request requires ${requested} reserved tokens; ${remaining} remain in the authorized allowance.`,remainingTokens:remaining,requestedTokens:requested,attemptedModels:['openai:preparation-retry-fixture']};
  await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[job.id,active.lease,measured]);
  const correction=(await one('select project_worker_request_correction($1) c',[job.id])).c;
  assert.equal(correction.assignmentId,job.id);assert.equal(correction.resources.tokens,role==='compose'?38868:6200);
  await db.query('savepoint paid_lifecycle_rejection');await db.query('reset role');
  await db.query("update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,operation}','\"execution\"'::jsonb) where id=$1",[routingId]);
  await db.query('set role service_role');assert.equal((await one('select project_worker_request_correction($1) c',[job.id])).c,null);
  await db.query('rollback to savepoint paid_lifecycle_rejection');
  const measuredSession=await c.session();await runCorrection(db,[],measuredSession,'request');
  assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[measuredSession.job])).n,0);
  await c.schedule();const admitted=await claim();assert.equal(admitted.job.id,job.id);assert.equal(admitted.job.attempts,role==='compose'?3:2);
  await pay(admitted.job,requested);
  await db.query('rollback');
  console.log('LIFECYCLE_REQUEST_ADMISSION_PASS: '+role+' authenticated retained recovery, deterministic measured correction, paid/uncertain/foreign/replay rejection and native executable capacity');
  if(role==='compose'){
   const compositionRouting=randomUUID();
   assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,$5) ok',[job.id,next.job.lease,compositionRouting,'openai:preparation-retry-fixture',100])).ok,true);
   await db.query('select finish_mission_call($1,$2)',[compositionRouting,50]);
   await db.query('select finish_mission_call($1,$2,$3)',[compositionRouting,50,{provider:'openai',model:'preparation-retry-fixture',operation:'routing',id:'resp_compose_route_'+compositionRouting,usage:{input_tokens:40,output_tokens:10,total_tokens:50}}]);
   await pay(next.job);
   await db.query("select commit_mission_work($1,$2,$3,'[]','completed',null,null)",[job.id,next.job.lease,{text:'Synthetic composed findings for independent review.',provider:'openai',model:'preparation-retry-fixture'}]);
  }else assert.equal(next.job.agent_id,c.reviewer.agent_id,'The distinct reviewer retains the independent review assignment');
 }
 assert.equal((await one('select count(*)::int n from project_organization_nodes where project_id=$1',[project])).n,3);
 assert.equal((await one("select count(*)::int n from project_organization_exceptions where project_id=$1 and status='resolved'",[project])).n,0);
 console.log('WORKER_COMMISSIONING_EVIDENCE_PASS: real rollback, mission-completion guard, retained paid history, one bounded authenticated resume, deterministic research/compose/review commissioning, no extra management dispatch');
 console.log('WORKER_RESOURCE_ADMISSION_PASS: retained identities, authenticated correction, concurrent lease fence, immutable history, exact worker capacity, no live inference');
}

async function assertDelegatedMissionCapacity(db,c,job){
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
 const capacity=async(lease=job.lease)=>(await one('select mission_call_capacity($1,$2) c',[job.id,lease])).c;
 const before=await capacity();assert.ok(before.authorized&&before.remainingTokens>37);
 await db.query('reset role');
 const guard=(await one("select prosrc from pg_proc where oid='public.project_org_call_guard()'::regprocedure")).prosrc;
 await db.query(readFileSync('supabase/migrations/20261202164000_delegated_mission_capacity.sql','utf8').replace(/^BEGIN;\n/,'').replace(/\nCOMMIT;\s*$/,''));
 assert.equal((await one("select prosrc from pg_proc where oid='public.project_org_call_guard()'::regprocedure")).prosrc,guard,'Atomic admission and charging remain unchanged');
 const rights=await one("select prosecdef,proconfig,has_function_privilege('service_role',oid,'EXECUTE') service,has_function_privilege('anon',oid,'EXECUTE') anon,has_function_privilege('authenticated',oid,'EXECUTE') authenticated from pg_proc where oid='public.mission_call_capacity(uuid,uuid)'::regprocedure");
 assert.equal(rights.prosecdef,true);assert.ok(rights.proconfig.includes('search_path=public, pg_temp'));assert.equal(rights.service,true);assert.equal(rights.anon,false);assert.equal(rights.authenticated,false);
 assert.equal((await one("select has_function_privilege('service_role','public.project_org_remaining_tokens(uuid)','EXECUTE') ok")).ok,false,'Private ledger helper is not exposed');
 await db.query('set role service_role');
 for(const lease of [null,randomUUID()])assert.equal((await capacity(lease)).authorized,false,'Only the exact live nonnull lease can observe capacity');
 for(const node of [c.reviewer.id,c.director.id]){
  await db.query('savepoint delegated_capacity');await db.query('reset role');
  const old=await one('select token_limit,project_org_remaining_tokens(id) remaining from project_organization_nodes where id=$1',[node]);
  assert.ok(Number(old.remaining)>37);
  await db.query('alter table project_organization_nodes disable trigger project_org_immutable');
  await db.query('update project_organization_nodes set token_limit=token_limit-$2+37 where id=$1',[node,old.remaining]);
  await db.query('alter table project_organization_nodes enable trigger project_org_immutable');
  assert.equal((await one('select project_org_remaining_tokens($1) n',[c.reviewer.id])).n,'37');
  await db.query('set role service_role');
  assert.equal((await capacity()).remainingTokens,37,node===c.reviewer.id?'Actual worker cumulative allocation clamps capacity':'Ancestor cumulative allocation clamps capacity');
  await db.query('rollback to savepoint delegated_capacity');
  for(const amendment of ["status='blocked'","deadline=now()-interval '1 second'"]){
   await db.query('savepoint delegated_capacity');await db.query('reset role');
   await db.query('alter table project_organization_nodes disable trigger project_org_immutable');
   await db.query('update project_organization_nodes set '+amendment+' where id=$1',[node]);
   await db.query('alter table project_organization_nodes enable trigger project_org_immutable');
   assert.equal((await one("select tgenabled from pg_trigger where tgrelid='project_organization_nodes'::regclass and tgname='project_org_immutable'")).tgenabled,'O');
   await db.query('set role service_role');assert.equal((await capacity()).remainingTokens,0,'Inactive or expired delegated authority has no capacity');
   await db.query('rollback to savepoint delegated_capacity');
  }
 }
 // This isolated branch control changes only the existing mode predicate.
 // It proves provider-controlled work still uses its prior capacity semantics;
 // it does not assert or fabricate a provider execution authorization.
 await db.query('savepoint provider_capacity_branch');await db.query('reset role');
 await db.query('create or replace function public.project_provider_mode(p_project uuid) returns boolean language sql stable security definer set search_path=public as $$select true$$');
 await db.query("update project_organization_nodes set status='blocked' where id=$1",[c.reviewer.id]);
 await db.query('set role service_role');assert.deepEqual(await capacity(),before,'Provider-controlled branch retains its existing capacity result');
 await db.query('rollback to savepoint provider_capacity_branch');
 for(const leaseState of ["lease_until=null","lease_until=now()-interval '1 second'"]){
  await db.query('savepoint capacity_expired_lease');await db.query('reset role');
  await db.query('update mission_assignments set '+leaseState+' where id=$1',[job.id]);await db.query('set role service_role');
  assert.equal((await capacity()).authorized,false);await db.query('rollback to savepoint capacity_expired_lease');
 }
 console.log('DELEGATED_MISSION_CAPACITY_PASS: native claimed review obeys worker and ancestor limits; expired/inactive authority returns zero; exact lease and private ledger ACL retained; provider branch unchanged');
}

async function assertResearchOwnerResourceRenewal(db,c,job){
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
 await db.query('savepoint research_owner_renewal');
 const route=randomUUID();
 assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,1000) ok',[job.id,job.lease,route,'openai:preparation-retry-fixture'])).ok,true);
 await db.query('select finish_mission_call($1,50)',[route]);
 await db.query('select finish_mission_call($1,50,$2)',[route,{provider:'openai',model:'preparation-retry-fixture',operation:'routing',id:'resp_renewal_'+route,usage:{input_tokens:40,output_tokens:10,total_tokens:50}}]);
 const detail='Delegated resource authority exhausted';
 await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[job.id,job.lease,{detail,admissionDenied:true}]);
 const manager=await c.session();
 await c.decide(manager,[{action:'exception',reason:'resources',detail:'The retained review cannot fit its current delegated resources. Owner capacity approval is required.'}]);
 await db.query("select finish_work_project($1,$2,'block',$3)",[c.project,await c.leaseProject(),{detail:'Owner authorization required for retained review capacity.'}]);
 await db.query('reset role');
 // The production appointments share the exact project cutoff. Align only this
 // fixture's one-second appointment offset, then restore the actual guard.
 await db.query('alter table project_organization_nodes disable trigger project_org_immutable');
 await db.query('update project_organization_nodes set deadline=(select deadline from work_projects where id=$1) where project_id=$1',[c.project]);
 await db.query('alter table project_organization_nodes enable trigger project_org_immutable');
 await db.query("update work_projects set progress_since=now()-interval '1 day' where id=$1",[c.project]);
 // Stress the independent mission ledger at the observed production counters.
 // This only raises fixture consumption; settled assignment receipts remain
 // unchanged and the owner procedure must not replenish these stage ceilings.
 await db.query('update agent_missions set token_allowance=120000,actual_tokens=82420,reserved_tokens=82420,calls=6,routing_calls=11,max_calls=12 where id=$1',[c.mission.id]);
 await db.query(readFileSync('supabase/migrations/20261202170000_research_owner_resource_renewal.sql','utf8').replace(/^BEGIN;\n/m,'').replace(/\nCOMMIT;\s*$/,''));
 await db.query('set role service_role');
 const offer=async(owner=c.owner)=>(await one('select project_research_resource_offer($1,$2) o',[owner,c.project])).o;
 const approved=await offer();assert.ok(approved,'Native failed-review/resources-decision checkpoint must yield the owner proposal');
 assert.equal(approved.reviewAssignmentId,job.id);assert.equal(approved.routingTokensAlreadyCharged,1000);assert.ok(approved.proposedCeiling>approved.authorized);
 const snapshot=()=>one(`select
  (select to_jsonb(p) from work_projects p where p.id=$1) project,
  (select to_jsonb(m) from agent_missions m where m.id=$2) mission,
  (select to_jsonb(j) from mission_assignments j where j.id=$3) job,
  (select to_jsonb(x) from project_worker_contracts x where x.target_assignment=$3) contract,
  (select to_jsonb(x) from project_worker_admissions x where x.assignment_id=$3) admission,
  (select to_jsonb(a) from project_organization_authority a where a.project_id=$1) authority,
  (select jsonb_agg(to_jsonb(j) order by j.id) from mission_assignments j where j.mission_id=$2 and j.id<>$3) completed,
  (select jsonb_agg(to_jsonb(call) order by call.id) from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1) calls,
  (select jsonb_agg(to_jsonb(e) order by e.id) from project_events e where e.project_id=$1 and e.event='organization_financial_authority') "financialReceipts"`,[c.project,c.mission.id,job.id]);
 const before=await snapshot(),approval=randomUUID(),release='a'.repeat(40);
 const authorize=(owner=c.owner,hash=approved.scopeHash,ceiling=approved.proposedCeiling,hours=48,nonce=approval)=>db.query('select project_authorize_research_resources($1,$2,$3,$4,$5,$6,$7) r',[owner,c.project,hash,ceiling,hours,nonce,release]);
 await db.query('savepoint forged_owner_renewal');await db.query('reset role');await db.query('grant insert on project_events to service_role');await db.query('set role service_role');
 await assert.rejects(db.query("insert into project_events(project_id,event,data) values($1,'research_resource_authorization',$2)",[c.project,{ownerId:c.owner,approvalRef:approval,scopeHash:approved.scopeHash,offer:approved}]),/authenticated native authority writer/);
 await db.query('rollback to savepoint forged_owner_renewal');
 assert.equal(await offer(randomUUID()),null);
 for(const args of [[randomUUID()],[c.owner,'b'.repeat(64)],[c.owner,approved.scopeHash,approved.proposedCeiling+1],[c.owner,approved.scopeHash,approved.proposedCeiling,24]]){
  await db.query('savepoint denied_owner_renewal');await assert.rejects(authorize(...args),/Exact current owner-approved/);await db.query('rollback to savepoint denied_owner_renewal');
 }
 for(const [sql,args] of [
  ["update mission_calls set provider_receipt=jsonb_set(provider_receipt,'{receipt,operation}','\"execution\"') where id=$1",[route]],
  ['update mission_calls set actual_tokens=null where id=$1',[route]],
  ['update project_organization_authority set ceiling_microusd=ceiling_microusd+1 where project_id=$1',[c.project]],
  ["update mission_assignments set detail='Unrelated worker failure',result='{}' where id=$1",[job.id]],
 ]){
  await db.query('savepoint denied_owner_renewal');await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');
  assert.equal(await offer(),null,sql);await assert.rejects(authorize(),/Exact current owner-approved/);await db.query('rollback to savepoint denied_owner_renewal');
 }
 await db.query('savepoint stale_owner_renewal');await db.query('reset role');
 await db.query("update mission_assignments set detail=detail||' additional diagnostic',result=jsonb_set(result,'{detail}',to_jsonb(detail||' additional diagnostic')) where id=$1",[job.id]);await db.query('set role service_role');
 assert.notEqual((await offer()).scopeHash,approved.scopeHash);await assert.rejects(authorize(),/Exact current owner-approved/);await db.query('rollback to savepoint stale_owner_renewal');
 const result=(await authorize()).rows[0].r;assert.equal(result.status,'running');assert.equal(result.assignmentId,job.id);
 const after=await snapshot();
 for(const key of ['calls','completed','admission'])assert.deepEqual(after[key],before[key],key+' remains unchanged by owner renewal');
 for(const key of ['attempts','result','instruction','agent_id'])assert.deepEqual(after.job[key],before.job[key],key+' remains on the same review assignment');
 assert.equal(after.job.status,'queued');assert.equal(after.project.token_allowance,approved.proposedCeiling);
 for(const key of ['max_cycles','max_missions','cycles','failures','progress_since','spec','objective','clarifications','repository_id'])assert.deepEqual(after.project[key],before.project[key],key+' is not reset by resource approval');
 for(const key of ['token_allowance','actual_tokens','reserved_tokens','calls','routing_calls','max_calls'])assert.equal(after.mission[key],before.mission[key],key+' mission authority and consumption are preserved');
 for(const key of ['owner_id','objective_hash','ceiling_microusd','per_call_microusd','autonomous_execution'])assert.deepEqual(after.authority[key],before.authority[key],key+' financial authority remains unchanged');
 assert.equal(approved.renewedReviewTokens,Math.max(Number(before.contract.token_limit),1000+Math.max(Number(before.contract.token_limit),Number(before.contract.contract.estimate.tokens))));
 assert.equal(Number(after.contract.token_limit),approved.renewedReviewTokens);assert.equal(after.contract.deadline,after.project.deadline);
 for(const key of ['id','worker_id','manager_id','target_assignment','max_assignments'])assert.deepEqual(after.contract[key],before.contract[key]);
 assert.deepEqual(after.financialReceipts.filter(e=>before.financialReceipts.some(old=>old.id===e.id)),before.financialReceipts,'Original signed financial receipts remain intact');
 const receipt=await one("select * from project_events where project_id=$1 and event='research_resource_authorization'",[c.project]);
 assert.deepEqual(receipt.data.priorAssignment,before.job);assert.deepEqual(receipt.data.priorContract,before.contract);assert.equal(receipt.data.approvalRef,approval);
 for(const change of receipt.data.nodeChanges)assert.deepEqual((await one('select to_jsonb(n) n from project_organization_nodes n where id=$1',[change.next.id])).n,change.next);
 await db.query('savepoint immutable_owner_renewal');await db.query('reset role');await assert.rejects(db.query("update project_events set data='{}' where id=$1",[receipt.id]),/append-only/);await db.query('rollback to savepoint immutable_owner_renewal');
 await db.query('savepoint replay_owner_renewal');await assert.rejects(authorize(),/Exact current owner-approved/);await db.query('rollback to savepoint replay_owner_renewal');
 for(let poll=0;poll<2;poll++){
  assert.equal((await one("select finish_work_project($1,$2,'wait','{}') ok",[c.project,await c.leaseProject()])).ok,true);
  const waiting=await one('select status,progress_since from work_projects where id=$1',[c.project]);
  assert.equal(waiting.status,'running','The immutable owner approval establishes the bounded watchdog interval');
  assert.equal(waiting.progress_since.getTime(),Date.parse(before.project.progress_since),'Polling never rewrites the historical progress clock');
 }
 // Production claims use the next RPC transaction. This rollback-isolated
 // fixture retains its original now(), so cross only the scheduling barrier;
 // all owner, contract, lease, accounting and admission guards stay active.
 const scheduling=await one('select available_at>transaction_timestamp() newer,available_at<=clock_timestamp() ready from mission_assignments where id=$1',[job.id]);
 assert.deepEqual(scheduling,{newer:true,ready:true});
 await db.query('reset role');await db.query('update mission_assignments set available_at=transaction_timestamp() where id=$1',[job.id]);await db.query('set role service_role');
 const claimed=(await one('select claim_mission_work() c')).c;assert.ok(claimed,'Native claim must admit the retained review after its queue time arrives');assert.equal(claimed.job.id,job.id);assert.equal(claimed.job.attempts,before.job.attempts+1);
 const capacity=(await one('select mission_call_capacity($1,$2) c',[job.id,claimed.job.lease])).c;
 console.log('RESEARCH_RENEWAL_NATIVE_CAPACITY: '+JSON.stringify({priorSmart:Number(before.contract.token_limit),priorRouting:approved.routingTokensAlreadyCharged,renewedSmart:approved.renewedReviewTokens,missionAllowance:120000,missionCharged:82420,missionRemaining:37580,nativeRemaining:capacity.remainingTokens}));
 assert.equal(capacity.authorized,true,'Same retained review is executable under the new authenticated owner window');
 assert.ok(capacity.remainingTokens>=Number(before.contract.contract.estimate.tokens),'The actual native capacity covers the retained measured review request');
 assert.ok(approved.renewedReviewTokens-approved.routingTokensAlreadyCharged>=Number(before.contract.token_limit),'Historical routing is funded above the full original SMART ceiling');
 assert.equal(capacity.remainingTokens,Math.min(Number(before.contract.token_limit),37580),'Native capacity obeys both the original SMART ceiling and the unchanged mission ceiling');
 assert.ok(capacity.remainingTokens<=37580,'The unchanged mission allowance remains an independent admission bound');
 assert.deepEqual((await snapshot()).calls,before.calls,'Owner approval and re-claim purchase no inference');
 const nextRoute=randomUUID(),nextExecution=randomUUID();
 assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,4686) ok',[job.id,claimed.job.lease,nextRoute,'openai:preparation-retry-fixture'])).ok,true);
 await db.query('select finish_mission_call($1,50)',[nextRoute]);
 assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,15907) ok',[job.id,claimed.job.lease,nextExecution,'openai:preparation-retry-fixture'])).ok,true,'Actual measured routing plus execution request fits the unchanged mission counters');
 const consumed=await one('select calls,routing_calls,max_calls,token_allowance from agent_missions where id=$1',[c.mission.id]);
 assert.deepEqual(consumed,{calls:7,routing_calls:12,max_calls:12,token_allowance:120000});
 assert.deepEqual((await snapshot()).calls.filter(call=>before.calls.some(old=>old.id===call.id)),before.calls,'New native reservations never rewrite prior charges');
 await db.query('rollback to savepoint research_owner_renewal');
 console.log('RESEARCH_OWNER_RESOURCE_RENEWAL_PASS: authenticated exact proposal; stale/foreign/paid/unsettled/replay denied; original charges, completed work, counters, review identity and financial ceilings retained; same review claimed');
}

export function assertHistoricalReviewProjection(){
 const {researchRecoveryEvidence}=modules()('@/lib/missions/research-evidence');
 const head='a'.repeat(40),scope='b'.repeat(64),contract='c'.repeat(64),tree='d'.repeat(40);
 const history={kind:'prior-source-technical-history',sourceProjectId:'source',taskId:'task',developmentMissionId:'development',headSha:head,
  reviewedScopeHash:scope,reviewedContractHash:contract,verificationDigest:'e'.repeat(64),authorizesChild:false,acceptsChangedCode:false,
  note:'Historical technical acceptance only; no current or visual acceptance.',
  verification:{observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,sourceTreeSha:tree,baseSha:'f'.repeat(40),
   projectAcceptance:{version:1,projectId:'source',headSha:head,contractHash:contract,passed:true,checks:[{name:'Original rule check',passed:true,detail:'Historical passing check detail'}]}},
  review:{kind:'retained-final-review-settlement',receiptId:'receipt',authorizationId:'authority',qualification:{candidateSha:head,scopeHash:scope,contractHash:contract,sourceTreeSha:tree,
   exitCode:0,phase:'final-review',runId:'run',artifactId:'artifact',artifactSha256:'1'.repeat(64),verificationDigest:'2'.repeat(64),workflowConclusion:'failure',
   findings:'OLD_SUCCESSFUL_REVIEW_PROSE',snapshots:[{head,status:[]}],providerUsage:{observedTokens:123,unknownUsage:0}}},
  workflowReceipt:{outcome:'BLOCKED',checks:{build:'failure'},run_id:1,repository:'owner/repository',providerExecutionEvidence:{failure:'NATIVE_HOST_DENIED: review candidate changed',candidateHead:head,findings:'OLD_DUPLICATE_REVIEW_PROSE',verification:'OLD_WORKFLOW_STDOUT',observedTokens:123,unknownUsage:0}}};
 const evidence={priorProject:{sourceProjectId:'source',technicalHistory:history,savedSpecification:{requirements:['Preserve all original requirements'],finalContract:{scenarios:[{name:'Complete original acceptance',steps:[{action:'click',selector:'#board'}]}]}}},
  currentCandidate:{text:'Complete current candidate'},completedSourceFindings:[{text:'Complete current source findings',sources:['primary-source']} ]};
 const before=JSON.stringify(evidence),projected=researchRecoveryEvidence(evidence,false),compact=projected.priorProject.technicalHistory;
 assert.equal(JSON.stringify(evidence),before,'Projection must not mutate durable source evidence');
 assert.equal(projected.priorProject.savedSpecification,evidence.priorProject.savedSpecification);
 assert.equal(projected.currentCandidate,evidence.currentCandidate);assert.equal(projected.completedSourceFindings,evidence.completedSourceFindings);
 assert.equal(compact.workflowReceipt.outcome,'BLOCKED');assert.equal(compact.workflowReceipt.providerExecutionEvidence.failure,history.workflowReceipt.providerExecutionEvidence.failure);
 assert.equal(compact.authorizesChild,false);assert.equal(compact.acceptsChangedCode,false);assert.equal(compact.review.receiptId,'receipt');
 assert.equal(compact.transportSummary.completeHistorySha256,createHash('sha256').update(JSON.stringify(history)).digest('hex'));
 assert.equal(compact.verification.projectAcceptance.checks[0].name,'Original rule check');assert.equal(compact.verification.projectAcceptance.checks[0].passed,true);
 for(const omitted of ['OLD_SUCCESSFUL_REVIEW_PROSE','OLD_DUPLICATE_REVIEW_PROSE','OLD_WORKFLOW_STDOUT'])assert.ok(!JSON.stringify(projected).includes(omitted));
 for(const mutate of [h=>h.verification.testedHeadSha='changed',h=>h.verification.projectAcceptance.passed=false,h=>h.verification.projectAcceptance.checks[0].passed=false,h=>h.review.qualification.exitCode=1,h=>h.sourceProjectId='foreign',h=>h.authorizesChild=true]){
  const invalid=JSON.parse(before);mutate(invalid.priorProject.technicalHistory);
  assert.equal(researchRecoveryEvidence(invalid,false),invalid,'Unrecognized or failed historical evidence must remain complete');
 }
 console.log('HISTORICAL_REVIEW_PROJECTION_PASS: current requirements/candidate/findings untouched; immutable identities and failed outer workflow retained; malformed or failed history unchanged');
}
