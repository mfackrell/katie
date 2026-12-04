import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {modules} from './load-project-modules.mjs';

const migration='20261204003000_package_native_resource_amendment.sql';
// The first branch is rollback-only. The paid historical attempt below still
// begins under the actual former 60k native limit, so its failure is reproduced.
export async function assertInitialNativeResourceProjection(db,c){
 await c.probe(async()=>{
  await db.query('reset role');await c.install('20261203234500_ordinary_native_dispatch_wait.sql');await c.install(migration);await db.query('set role service_role');
  assert.equal((await c.one('select project_org_prepare_native($1,$2) ok',[c.development.job.id,c.development.job.lease])).ok,true);
  const a=(await c.one('select developer_authority from benchmark_native_spending_approvals where task_id=$1',[c.development.job.id])).developer_authority;
  assert.equal(a.limits.developmentTokens,150000,'Accepted 90k SMART work retains its separate 60k completion reserve');
  assert.equal(a.limits.cumulativeTokens,210000,'Independent assessment retains its separate 60k reserve');
  assert.equal(a.limits.completionTokens,60000);assert.equal(a.limits.assessmentTokens,60000);
 });
}

export async function assertPackageNativeResources(db,c){
 const {one,project,job,approval,probe,install,leaseProject}=c;
 const release='e'.repeat(40),token=randomBytes(32).toString('hex');
 const grant=(await one('select developer_issue_execution_grant($1,$2,$3,$4) g',[approval.id,job.id,token,release])).g;
 assert.ok(grant.executionEpoch);
 const paid=[];
 for(const [reserved,actual] of [[12519,7484],[17077,12077],[18516,13520],[21198,19097]]){
  const op=(await one('select developer_native_reserve($1,$2,$3,$4,$5,$6) id',[token,project,grant.executionEpoch,randomUUID(),approval.model,reserved])).id;
  const linked=(await one('select legacy_mission_call_id id from benchmark_budget_calls where id=$1',[op])).id;
  await db.query('select benchmark_reconcile_provider_usage($1,$2,$3,true)',[linked,'resp_fixture_'+op,{input_tokens:actual-1000,output_tokens:1000,total_tokens:actual}]);
  paid.push(op);
 }
 const paidRows=(await db.query('select to_jsonb(b) row from benchmark_budget_calls b where account_id=$1 order by id',[approval.account_id])).rows.map(r=>r.row);
 assert.equal(paidRows.length,4);assert.equal(paidRows.reduce((s,r)=>s+r.actual_tokens,0),52178);assert.equal(paidRows.reduce((s,r)=>s+r.reserved_tokens,0),69310);
 await probe(()=>assert.rejects(()=>db.query('select developer_native_reserve($1,$2,$3,$4,$5,24533)',[token,project,grant.executionEpoch,randomUUID(),approval.model]),/capacity|reserve|admission/i));
 assert.equal((await one('select count(*)::int n from benchmark_budget_calls where account_id=$1',[approval.account_id])).n,4,'Denied request purchases nothing');
 const receipt={version:1,repository:'mfackrell/katie',issue_number:1238,run_id:47229985534,outcome:'BLOCKED',checks:{build:'skipped',test:'false',review:'skipped',repair:'skipped',retest:'skipped',final_review:'skipped'},pr_url:null,tested_head_sha:null,reviewed_head_sha:null};
 const active=(await one('select claim_mission_work() c')).c;assert.equal(active.job.id,job.id);
 const external=(await one('select external from agent_tasks where id=$1',[job.id])).external;
 const detail='GATEWAY_ADMISSION_DENIED: fifth authenticated reservation exceeds existing native capacity.';
 const blocked=(await one("select save_project_development_dispatch($1,$2,'blocked',$3,$4) t",[job.id,active.job.lease,detail,{...external,issueNumber:1238,runId:47229985534,receipt}])).t;
 assert.equal(blocked.status,'blocked');
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) ok",[job.id,active.job.lease,{detail,external:blocked.external}])).ok,true);
 const before=await c.snapshot();
 await db.query('reset role');await install(migration);await db.query('set role service_role');
 assert.deepEqual(await c.snapshot(),before,'Native resource migration rewrites no authority or historical state');
 const scheduled=(await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s;
 assert.ok(scheduled.missionId,JSON.stringify(scheduled));
 const managerClaim=(await one('select claim_mission_work() c')).c;assert.equal(managerClaim.mission.id,scheduled.missionId);
 const manager=await (await import('./assert-ordinary-management-archive.mjs')).assertOrdinaryManagementArchiveRetry(db,{...c,failedTask:blocked,failedReceipt:receipt,grant,managerClaim});
 let managerJob=manager.job??manager;
 const packageId=(await one('select package_id from project_work_package_attempts where mission_id=$1',[c.development.mission.id])).package_id;
 const capacity=async()=>(await one('select project_org_package_native_capacity($1,$2,$3) p',[managerJob.id,managerJob.lease,packageId])).p;
 const proof=await capacity();
 if(!proof)writeFileSync('/tmp/katie-native-capacity-proof-fixture.json',JSON.stringify({snapshot:await c.snapshot(),manager,run:(await db.query('select * from project_runs where project_id=$1',[project])).rows,admission:(await db.query('select * from project_worker_admissions where assignment_id=$1',[job.id])).rows,grant:(await db.query("select to_jsonb(g)-'token_digest' g from benchmark_execution_grants g where account_id=$1",[approval.account_id])).rows},null,2));
 assert.ok(proof,'Exact failed native package has capacity evidence under its immediate leased manager');
 assert.deepEqual(proof.usage,{nativeTokens:52178,smartTokens:69310,calls:4,packageTokens:69310});
 assert.equal(proof.current.developmentTokens,90000);assert.equal(proof.current.packageTokens,180000);
 assert.equal(proof.reserves.completionTokens,60000);assert.equal(proof.reserves.assessmentTokens,60000);
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await capacity(),null,sql);});
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update project_organization_scope_grants set paths=array['app/escaped/'] where node_id=$1",[c.coder.id]);
 await negative("update benchmark_budget_calls set state='unresolved' where id=$1",[paid[0]]);
 await probe(async()=>{await db.query('reset role');await db.query("update work_projects set deadline=now()-interval '1 second' where id=$1",[project]);await db.query('set role service_role');await assert.rejects(()=>capacity(),/Live management assignment/);});
 await probe(()=>assert.rejects(()=>db.query('select project_org_package_native_capacity($1,$2,$3)',[managerJob.id,randomUUID(),packageId]),/lease|authority|management/i));
 const snap=(await one('select benchmark_lifecycle_snapshot($1) s',[job.id])).s;
 const checkpoint={kind:'authenticated-clean-baseline',taskId:job.id,projectId:project,accountId:approval.account_id,approvalId:approval.id,grantId:grant.grantId??grant.id,runId:String(receipt.run_id),scopeHash:proof.scopeHash,baselineSha:snap.binding.baselineSha,releaseSha:release,sourceTreeSha:'a'.repeat(40),receiptHash:(await one("select encode(sha256(convert_to(project_canonical($1::jsonb),'UTF8')),'hex') h",[receipt])).h,accountingDigest:'b'.repeat(64),diagnosticsDigest:'c'.repeat(64),capacitySourceStateHash:proof.sourceStateHash,admission:{code:'GATEWAY_ADMISSION_DENIED',runId:String(receipt.run_id),jobId:'144694212828',requestHash:'d'.repeat(64),logDigest:'e'.repeat(64),reservationTokens:24533,inputTokens:19413,opaqueTokens:0,outputTokens:4096,protocolTokens:1024}};
 if(!checkpoint.grantId)checkpoint.grantId=(await one('select id from benchmark_execution_grants where developer_approval_id=$1',[approval.id])).id;
 const limits={...proof.limits,cumulativeTokens:260000,developmentTokens:200000,developmentCalls:16,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:String(Math.max(Number(proof.limits.ceilingMicrousd),260000*Number(proof.pricing.rateMicrousdPerToken))),windowStartsAt:'unchanged',expiresAt:snap.position.expiresAt};
 const proposal={version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',binding:snap.binding,current:snap.position,snapshotHash:snap.snapshotHash,scope:snap.scope,acceptance:snap.acceptance,shortages:['The fifth reserved request cannot fit the current paid native and SMART envelope.'],remaining:{tokens:87822},proposed:limits,expiresAt:Date.now()+30*60*1000};
 let command;
 const decide=cmd=>db.query('select project_org_decide($1,$2,$3)',[managerJob.id,managerJob.lease,JSON.stringify([cmd])]);
 // Invalid proposal qualification is isolated; it is not a real amendment
 // created after the retained manager began, and must not become its authority.
 await probe(async()=>{
 const offer=(await one('select benchmark_lifecycle_offer($1,$2,$3) o',[job.id,proposal,checkpoint])).o;
 command={action:'repair_package',packageId,resources:{previousContractHash:proof.developmentContractHash,previousPackageHash:proof.packageContractHash,developmentTokens:140000,developmentCalls:12,packageTokens:200000,reason:'Continue the exact blocked request and retain completion and independent assessment reserves.',proposalId:offer.id}};

 await probe(()=>assert.rejects(()=>decide({...command,resources:{...command.resources,previousContractHash:'0'.repeat(64)}}),/Exact failed|source|hash/i));
 await probe(()=>assert.rejects(()=>decide({...command,resources:{...command.resources,previousPackageHash:'0'.repeat(64)}}),/Exact failed|source|hash/i));
 await probe(()=>assert.rejects(()=>decide({...command,resources:{...command.resources,packageTokens:180000}}),/protected reserves|commitments/i));
 await probe(()=>assert.rejects(()=>db.query("select benchmark_lifecycle_decide($1,$2,$3,'approved',$4)",[c.owner,job.id,offer.id,release]),/active original execution mission/));
 await probe(async()=>{
  const original=(await one('select token_limit::int token_limit from project_worker_contracts where package_id=$1 and role=\'development\'',[packageId])).token_limit;
  try{await decide({action:'repair_package',packageId});}catch(error){assert.match(error.message,/repair|rejected|package|native|checkpoint/i);return;}
  assert.equal((await one('select token_limit::int token_limit from project_worker_contracts where package_id=$1 and role=\'development\'',[packageId])).token_limit,original,'Plain repair cannot silently enlarge native resources');
 });
 });
 const retained=await (await import('./assert-retained-native-resource-floor.mjs')).assertRetainedNativeResourceFloor(db,{...c,manager,capacity,nativeCheckpoint:checkpoint,paid});
 managerJob=retained.claim.job;
 const retainedCapacity=await capacity();assert.ok(retainedCapacity);
 const currentSnapshot=async()=>(await one('select benchmark_lifecycle_snapshot($1) s',[job.id])).s;
 const currentCheckpoint={...checkpoint};delete currentCheckpoint.capacitySourceStateHash;
 const rpc=async(name,args)=>{
  if(name==='project_org_package_native_capacity')return (await one('select project_org_package_native_capacity($1,$2,$3) p',[args.p_job,args.p_lease,args.p_package])).p;
  if(name==='project_org_retained_package_commands')return (await one('select project_org_retained_package_commands($1,$2) p',[args.p_job,args.p_lease])).p;
  if(name==='benchmark_lifecycle_offer')return (await one('select benchmark_lifecycle_offer($1,$2,$3) p',[args.p_task,args.p_proposal,args.p_checkpoint])).p;
  return c.rpc(name,args);
 };
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>c.adapter},'@/lib/missions/store':{readMission:c.readMission,rpc},
  '@/lib/agents/development':{authenticatedNativePackageCapacityCheckpoint:async task=>{assert.equal(task,job.id);return {snapshot:await currentSnapshot(),checkpoint:currentCheckpoint};}},
 });
 const history=await c.snapshot(),parent=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 let modelCalls=0;
 await load('@/lib/projects/organization').executeManagementClaim(retained.claim,async()=>{modelCalls++;throw Error('Retained paid native resource decision must not purchase inference');});
 assert.equal(modelCalls,0);
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[managerJob.id])).n,0);
 const acceptedEvent=(await one("select data from project_events where project_id=$1 and event='worker_resource_amended' and data->>'decisionAssignmentId'=$2",[project,managerJob.id])).data;
 command=acceptedEvent.command;
 const acceptedRaw=structuredClone(command);delete acceptedRaw.resources.proposalId;
 assert.deepEqual(acceptedRaw,retained.raw,'Saved raw six-call decision changes only by the existing server proposal identity');
 assert.equal(command.resources.developmentCalls,6);
 assert.equal((await one('select project_org_retained_package_proposal($1,$2) p',[project,retained.source.job.id])).p,null,'Consumed retained source cannot create another continuation');
 assert.deepEqual((await one('select to_jsonb(j) j from mission_assignments j where id=$1',[retained.source.job.id])).j,retained.history.mission_assignments.find(row=>row.id===retained.source.job.id));
 for(const row of retained.history.mission_calls)assert.deepEqual((await one('select to_jsonb(c) c from mission_calls c where id=$1',[row.id])).c,row,'Every paid management and native receipt remains unchanged');

 const successor=(await one('select to_jsonb(a) a from benchmark_native_spending_approvals a where previous_developer_approval_id=$1',[approval.id])).a;
 assert.ok(successor);assert.equal(successor.developer_authority.limits.developmentTokens,205000);assert.equal(successor.developer_authority.limits.cumulativeTokens,265000);assert.equal(successor.developer_authority.limits.developmentCalls,12,'Existing eight native calls plus four protected completion calls are retained');assert.equal(successor.task_id,job.id);assert.equal(successor.account_id,approval.account_id);assert.equal(successor.deadline,approval.deadline);
 assert.deepEqual((await one('select to_jsonb(a) a from benchmark_native_spending_approvals a where id=$1',[approval.id])).a,history.benchmark_native_spending_approvals.find(a=>a.id===approval.id));
 assert.deepEqual((await db.query('select to_jsonb(b) row from benchmark_budget_calls b where account_id=$1 order by id',[approval.account_id])).rows.map(r=>r.row),paidRows,'All original authenticated charges remain byte-for-byte');
 const after=await c.snapshot();
 for(const name of ['project_work_package_attempts','project_organization_authority','project_organization_scope_grants','project_execution_windows'])assert.deepEqual(after[name],history[name],name+' unchanged');
 for(const contract of history.project_worker_contracts.filter(row=>row.package_id===packageId&&row.role!=='development'))assert.deepEqual(after.project_worker_contracts.find(row=>row.id===contract.id),contract,'Completion and independent review contracts remain unchanged');
 const current=(await one('select to_jsonb(p) p from work_projects p where id=$1',[project])).p;
 for(const key of ['token_allowance','max_cycles','max_missions','deadline','cycles'])assert.deepEqual(current[key],parent[key],key+' unchanged');
 assert.equal((await one('select attempts from mission_assignments where id=$1',[job.id])).attempts,history.mission_assignments.find(j=>j.id===job.id).attempts);
 assert.equal((await one('select token_limit::int token_limit from project_worker_contracts where package_id=$1 and role=\'development\'',[packageId])).token_limit,145000);
 assert.equal((await one('select token_limit::int token_limit from project_work_packages where id=$1',[packageId])).token_limit,235000);
 await probe(()=>assert.rejects(()=>capacity(),/lease|authority|management/i));
 await probe(()=>assert.rejects(()=>decide(command),/Exact failed|authority|management|lease/i));
 // Existing project_org_decide completes its manager and restores the source.
 assert.equal((await one('select status from mission_assignments where id=$1',[managerJob.id])).status,'completed');
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,c.development.mission.id);
 assert.equal((await one('select developer_gateway_execution_live($1,$2,$3) ok',[token,project,grant.executionEpoch])).ok,false,'Previous execution token is stopped');
 assert.equal((await one('select developer_claim_dispatch($1,$2) ok',[successor.id,release])).ok,true);
 const nextToken=randomBytes(32).toString('hex');
 const next=(await one('select developer_issue_execution_grant($1,$2,$3,$4) g',[successor.id,job.id,nextToken,release])).g;
 const resumed=(await one('select developer_native_reserve($1,$2,$3,$4,$5,24533) id',[nextToken,project,next.executionEpoch,randomUUID(),approval.model])).id;
 assert.ok(resumed,'Same fifth request now fits explicit manager authority without resetting prior charges');
 const linked=(await one('select legacy_mission_call_id id from benchmark_budget_calls where id=$1',[resumed])).id;
 await db.query('select benchmark_reconcile_provider_usage($1,$2,$3,true)',[linked,'resp_fixture_'+resumed,{input_tokens:1000,output_tokens:100,total_tokens:1100}]);
 console.log('RETAINED_NATIVE_RESOURCE_FLOOR_PASS: actual paid145k/6/235k rejection; immutable settled response and both failed managers; authenticated existing resume; marked manager purchases zero inference; raw6 retained with effective8 native-call floor; same fifth24533 request admitted');
 console.log('PACKAGE_NATIVE_RESOURCES_PASS: initial SMART90k+completion60k/account210k; real paid4 calls actual52178/conservative69310 and denied24533; leased-manager retained145k/package235k successor on same task/account/attempt; old charges, authority and deadlines preserved; protected reserves, owner, scope, stale hash, outstanding calls and replay rejected; unchanged fifth request admitted');
}
