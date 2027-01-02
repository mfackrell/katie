import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {gameFixture} from '../fixtures/game-project.mjs';
import {modules} from './load-project-modules.mjs';

export async function assertManagedSpecificationReview(db,c){
 const {project,child,compose,review,claimed,routingCall,executionCall,one,session,leaseProject,install,snapshot,probe}=c;
 for(const [id,actual,operation] of [[routingCall,3047,'routing'],[executionCall,14000,'execution']]){
  await db.query('select finish_mission_call($1,$2)',[id,actual]);
  await db.query('select finish_mission_call($1,$2,$3)',[id,actual,{id:'synthetic-response-'+id,requestId:'synthetic-request-'+id,provider:'openai',model:'gpt-5.3-codex',operation,responseStatus:'completed',usage:{total_tokens:actual}}]);
 }
 const game=gameFixture(),plan={name:'Counter fixture',summary:'Validated controlled counter specification',requirements:['Increment and preserve invalid state'],allowedPaths:game.allowedPaths,game:game.game,milestones:[{title:'Counter',instruction:'Implement the approved controlled counter',contract:game.contract}],finalContract:game.contract};
 modules()('@/lib/projects/contract').validateProjectPlan(plan);
 const text=JSON.stringify(plan),hash=createHash('sha256').update(text).digest('hex');
 const candidate={text,model:'gpt-5.3-codex',provider:'openai',sources:[],calculations:[],specificationNormalization:{operation:'canonical-validation-and-contract-expansion',candidateHash:hash,expandedHash:hash,independentReviewRequired:true}};
 assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed',null,null) ok",[compose.id,claimed.job.lease,candidate])).ok,true);
 // Install the existing production controller branch omitted by this older
 // fixture, retaining its native predicate, immutable receipt and scope guard.
 await db.query('reset role');
 await install('20261128233000_assessment_coordination_resume.sql');
 await install('20261129213000_unstarted_research_management_resume.sql');
 const context=readFileSync('supabase/migrations/20261130023000_management_context_preparation_resume.sql','utf8');
 const first=context.indexOf('DO $patch$'),second=context.indexOf('DO $patch$',first+1);
 await db.query(context.slice(context.indexOf('create unique index'),second));
 await install('20261023174000_resume_authorized_game_project.sql');
 const correction=readFileSync('supabase/migrations/20261201174500_lifecycle_request_admission.sql','utf8');
 await db.query(correction.slice(correction.indexOf('create or replace function public.project_worker_request_correction'),correction.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_contract')));
 const commitments=readFileSync('supabase/migrations/20261201153000_worker_commitment_accounting.sql','utf8');
 await db.query(commitments.slice(commitments.indexOf('CREATE OR REPLACE FUNCTION public.project_worker_unspent_commitments'),commitments.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_contract')));
 const allocation=readFileSync('supabase/migrations/20261202160500_worker_allocation_rebalance.sql','utf8');
 await db.query(allocation.slice(allocation.indexOf('CREATE FUNCTION public.project_org_review_token_plan')).replace(/^COMMIT;\s*$/gmi,''));
 const priorReview=readFileSync('supabase/migrations/20261202161000_deterministic_review_commissioning_resume.sql','utf8');
 const priorGuardStart=priorReview.indexOf('DO $patch$',priorReview.indexOf('-- A deployment race'));
 await db.query(priorReview.slice(priorGuardStart,priorReview.indexOf('-- The immutable',priorGuardStart)));
 await db.query('set role service_role');
 const overflow='Required management decision evidence exceeds bounded context; do not omit current contracts, unresolved exceptions, or necessary assignment results.';
 const overflowResult={detail:overflow,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}};
 const fail=async manager=>{
  const mission=(await one('select mission_id from mission_assignments where id=$1',[manager.job])).mission_id;
  await db.query("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null)",[manager.job,manager.lease,overflowResult]);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await leaseProject(),{detail:'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.'}]);
  await db.query('reset role');await db.query('update mission_assignments set attempts=1 where id=$1',[manager.job]);await db.query('set role service_role');
  assert.equal((await one('select project_management_context_preparation_failed($1) ok',[mission])).ok,true);
  return {...manager,mission};
 };
 const original=await fail(await session());
 await db.query('reset role');
 await db.query("update agent_missions set created_at=now()+interval '1 millisecond',updated_at=now()+interval '2 milliseconds' where id=$1",[original.mission]);
 await db.query('update mission_assignments j set created_at=m.created_at,updated_at=m.updated_at from agent_missions m where m.id=j.mission_id and m.id=$1',[original.mission]);
 await db.query('set role service_role');
 assert.equal((await one('select project_evidence from agent_missions where id=$1',[original.mission])).project_evidence.previousMissionId,child);
 await db.query('reset role');
 await db.query("update work_projects set budget_authorization_source='user_approved' where id=$1",[project]);
 await db.query("insert into project_events(project_id,event,data) select id,'resource_authorization',jsonb_build_object('approvalRef',$2::text,'oldAllowance',token_allowance-1,'newAllowance',token_allowance) from work_projects where id=$1",[project,randomUUID()]);
 await db.query('set role service_role');
 assert.equal((await one('select resume_authorized_game_project($1) ok',[project])).ok,true,'Reproduce actual legacy pointer loss');
 assert.equal((await one('select active_mission_id from work_projects where id=$1',[project])).active_mission_id,null);
 const detached=await fail(await session());
 assert.equal((await one('select project_evidence from agent_missions where id=$1',[detached.mission])).project_evidence.previousMissionId,null);
 // Separate production cron commits have ordered timestamps. This harness is
 // one transaction; represent that chronology before recording immutable state.
 await db.query('reset role');

 await db.query("update project_events set created_at=now()+interval '3 milliseconds' where project_id=$1 and event='developer_budget_recovery_started'",[project]);
 await db.query("update agent_missions set created_at=now()+interval '4 milliseconds',updated_at=now()+interval '5 milliseconds' where id=$1",[detached.mission]);
 await db.query('update mission_assignments j set created_at=m.created_at,updated_at=m.updated_at from agent_missions m where m.id=j.mission_id and m.id=$1',[detached.mission]);
 const before=await snapshot();
 const byMission=id=>before.agent_missions.find(m=>m.id===id);
 assert.ok(Date.parse(byMission(child).created_at)<Date.parse(byMission(original.mission).created_at),'Saved child precedes original coordinator');
 assert.ok(Date.parse(before.mission_assignments.find(j=>j.id===compose.id).updated_at)<=Date.parse(byMission(original.mission).created_at),'Completed candidate precedes original coordinator');
 const legacy=before.project_events.find(e=>e.project_id===project&&e.event==='developer_budget_recovery_started');
 assert.ok(Date.parse(legacy.created_at)>=Date.parse(byMission(original.mission).updated_at)&&Date.parse(legacy.created_at)<Date.parse(byMission(detached.mission).created_at),'Legacy pointer loss falls between the two failed coordinators');
 await install('20261203185000_preserve_managed_specification_review.sql');
 await db.query('set role service_role');
 assert.deepEqual(await snapshot(),before,'Migration changes no history, completed work or authority');
 const recover=async()=>(await one('select recover_game_specification_checkpoint($1) ok',[project])).ok;
 const negative=async(sql,args=[])=>probe(async()=>{await db.query('reset role');await db.query(sql,args);await db.query('set role service_role');assert.equal(await recover(),false,sql);});
 await negative("update work_projects set objective=objective||' changed' where id=$1",[project]);
 await negative('delete from standalone_owner_bindings where owner_id=$1 and actor_id=$2 and chat_id=$3',[c.owner,c.actor,c.chat]);
 await negative("update agent_missions set deadline=now()-interval '1 second' where id=$1",[child]);
 await negative('update mission_assignments set attempts=1 where id=$1',[review.id]);
 await negative("update mission_assignments set result=jsonb_set(result,'{text}',to_jsonb($2::text)) where id=$1",[compose.id,text+' ']);
 await negative('update mission_calls set provider_receipt=null where id=$1',[executionCall]);
 await negative("update mission_calls set status='uncertain' where id=$1",[executionCall]);
 await negative("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '1 minute' where id=$1",[project]);
 await negative("update agent_missions set calls=1 where id=$1",[original.mission]);
 assert.equal((await one('select resume_authorized_game_project($1) ok',[project])).ok,false,'Legacy resource recovery cannot replace managed checkpoints');
 assert.equal(await recover(),true,'Restore original coordinator while retaining completed compose and both zero-call failures');
 const after=await snapshot();
 for(const table of ['agent_missions','mission_assignments','project_runs','mission_calls','project_organization_nodes','project_organization_authority','project_worker_contracts','project_worker_admissions','project_organization_exceptions'])assert.deepEqual(after[table],before[table],table+' unchanged by pointer restoration');
 const priorProject=before.work_projects.find(p=>p.id===project),restoredProject=after.work_projects.find(p=>p.id===project);
 for(const key of Object.keys(priorProject))if(!['active_mission_id','detail','updated_at'].includes(key))assert.deepEqual(restoredProject[key],priorProject[key],key+' unchanged');
 assert.equal(restoredProject.active_mission_id,original.mission);assert.equal(restoredProject.status,'blocked');
 const receipt=after.project_events.find(e=>e.event==='game_specification_checkpoint_recovered'&&e.data.recoveryType==='restore_displaced_management_checkpoint');
 assert.equal(receipt.data.detachedMissionId,detached.mission);assert.equal(receipt.data.missionId,child);assert.equal(receipt.data.candidateHash,hash);
 for(const sql of ['delete from project_events where id=$1',"update project_events set data='{}' where id=$1"])await probe(async()=>{await db.query('reset role');await assert.rejects(()=>db.query(sql,[receipt.id]),/immutable|append-only/);});
 await probe(async()=>{await db.query('reset role');await db.query('update work_projects set active_mission_id=$2 where id=$1',[project,detached.mission]);await db.query('set role service_role');assert.equal(await recover(),false,'One pointer restoration per displaced coordinator');});
 assert.equal(await recover(),false,'Completed candidate cannot fork into another technical child');
 const controlHash=(await one("select 'management-context-preparation-v1:'||encode(sha256(convert_to(project_canonical(jsonb_build_array('management-context-preparation-v1',id,status,active_mission_id,updated_at)),'UTF8')),'hex') hash from work_projects where id=$1",[project])).hash;
 const resume=(actor=c.actor,chat=c.chat,hash=controlHash)=>db.query("select control_work_project($1,$2,$3,'resume',p_hash=>$4) p",[project,actor,chat,hash]);
 await probe(()=>assert.rejects(()=>resume(randomUUID()),/no rows|scope|owner|unavailable/i));
 await probe(()=>assert.rejects(()=>resume(c.actor,c.chat,'management-context-preparation-v1:'+'0'.repeat(64)),/changed after|preflight/i));
 // Dynamic evidence and retained findings still need the established model
 // path. Admitted mission evidence is immutable, so execute the exact installed
 // SQL eligibility predicate for each native path against typed saved-row
 // variants, then exercise the complete unchanged V1 RPC path below.
 const staticEvidence=modules()('@/lib/missions/initial-review-request').staticResearchReviewEvidence;
 const executiveMarker=modules()('@/lib/executive/source-handoff').EXECUTIVE_SOURCE_MARKER;
 const compatibility=[
  {objective:'Audit the operational workflow',reviews:[],deterministic:false},
  {objective:'AUDIT: assignment history and execution records',reviews:[],deterministic:false},
  {objective:'Audit workflowish behavior',reviews:[],deterministic:false},
  {objective:'Build the controlled counter'+executiveMarker,reviews:[],deterministic:false},
  {objective:'Build the controlled counter',reviews:[{findings:'Retain required prior correction'}],deterministic:false},
  {objective:'Audited operational workflow',reviews:[],deterministic:true},
  {objective:'Audit preworkflow behavior',reviews:[],deterministic:true},
  {objective:'Build the controlled counter'+executiveMarker.slice(1),reviews:[],deterministic:true},
  {objective:'Build the controlled counter',reviews:null,deterministic:true},
  {objective:'Build the controlled counter',reviews:{findings:'Non-array legacy metadata'},deterministic:true},
 ];
 const predicates=[];
 for(const signature of ['control_work_project(uuid,uuid,uuid,text,text,text,uuid)','project_org_review_token_plan(uuid,uuid,uuid,bigint)','project_org_call_guard()']){
  const definition=(await one('select pg_get_functiondef($1::regprocedure) body',[signature])).body;
  const marker="position(E'\\nExecutive source handoff:",start=definition.indexOf(marker),end=definition.indexOf('else true end',start)+'else true end'.length;
  assert.ok(start>=0&&end>start,signature+' retains installed static-review eligibility');
  assert.equal(definition.indexOf(marker,start+1),-1,signature+' has exactly one static-review predicate');
  predicates.push(definition.slice(start,end));
 }
 assert.ok(predicates.every(predicate=>predicate===predicates[0]),'Resume marker, native resource plan and inference guard use identical eligibility');
 for(const item of compatibility){
  assert.equal(staticEvidence(item.objective)&&!(Array.isArray(item.reviews)&&item.reviews.length),item.deterministic);
  for(const predicate of predicates){
   const result=await one('select ('+predicate+') eligible from (select $1::text objective,$2::jsonb project_evidence) saved',[item.objective,{specificationRecovery:{priorReviews:item.reviews}}]);
   assert.equal(result.eligible,item.deterministic,item.objective+' preserves native deterministic versus existing-model eligibility');
  }
 }
 const resumed=(await resume()).rows[0].p;assert.equal(resumed.active_mission_id,original.mission);assert.equal(resumed.status,'running');
 const resumedJob=(await one('select to_jsonb(j) j from mission_assignments j where id=$1',[original.job])).j;
 assert.equal(resumedJob.attempts,1);assert.deepEqual(resumedJob.result,overflowResult);
 assert.deepEqual(resumedJob.payload.deterministicReviewCommissioning,{assignmentId:review.id,checkpointMissionId:child});
 const resumeReceipt=await one("select * from project_events where project_id=$1 and event='resume' and data->>'recovery'='management-context-preparation' and data->>'assignmentId'=$2",[project,original.job]);
 assert.deepEqual(resumeReceipt.data.priorAssignment,before.mission_assignments.find(j=>j.id===original.job));
 assert.deepEqual(resumeReceipt.data.priorCheckpointAssignments.find(j=>j.id===compose.id).result,candidate);
 const managerClaim=(await one('select claim_mission_work() c')).c;
 assert.equal(managerClaim.job.id,original.job);assert.equal(managerClaim.job.attempts,2);
 for(const reserve of ['reserve_mission_call','reserve_mission_routing_call'])await probe(async()=>{await assert.rejects(()=>db.query('select '+reserve+'($1,$2,$3,$4,100)',[original.job,managerClaim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic.*review.*cannot purchase/i);});
 await probe(async()=>{await db.query('reset role');await db.query("update mission_assignments set payload=payload-'deterministicReviewCommissioning' where id=$1",[original.job]);await db.query('set role service_role');await assert.rejects(()=>db.query('select reserve_mission_call($1,$2,$3,$4,100)',[original.job,managerClaim.job.lease,randomUUID(),'openai:gpt-5.3-codex']),/Deterministic.*review.*cannot purchase/i);});
 const resource=async(worker=c.reviewer.id,tokens=10000)=>(await one('select project_org_review_token_plan($1,$2,$3,$4) plan',[original.job,managerClaim.job.lease,worker,tokens])).plan;
 const resources=await resource();assert.deepEqual(resources,{commands:[],availableTokens:24000});assert.equal(await resource(c.reviewer.id,24001),null);assert.equal(await resource(randomUUID()),null);
 await probe(async()=>{await db.query('reset role');await db.query("update mission_assignments set result=result-'specificationNormalization' where id=$1",[compose.id]);await db.query('set role service_role');assert.equal(await resource(),null);});
 const readMission=async id=>({mission:(await one('select to_jsonb(m) m from agent_missions m where id=$1',[id])).m,jobs:(await db.query('select to_jsonb(j) j from mission_assignments j where mission_id=$1 order by created_at,id',[id])).rows.map(r=>r.j)});
 const adapter={from(table){
  assert.match(table,/^[a-z_]+$/);let columns='*',where=[],values=[],orders=[],single=false,range;
  const q={select(v){assert.match(v,/^[a-z_,*]+$/);columns=v;return q;},eq(k,v){values.push(v);where.push(k+'=$'+values.length);return q;},in(k,v){values.push(v);where.push(k+'=any($'+values.length+')');return q;},order(k,o){orders.push(k+(o.ascending?' asc':' desc'));return q;},range(a,b){range=[a,b];return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},then(ok,bad){
   // This older schema has no readings of a repository, and an SQL error would end the surrounding transaction.
   if(table==='mission_repository_readings')return Promise.resolve({data:null,error:{message:'relation "mission_repository_readings" does not exist'}}).then(ok,bad);
   return db.query('select '+columns+' from '+table+(where.length?' where '+where.join(' and '):'')+(orders.length?' order by '+orders.join(','):'')+(range?' limit '+(range[1]-range[0]+1)+' offset '+range[0]:''),values).then(r=>{for(const row of r.rows)for(const key of ['reserved_tokens','actual_tokens','token_limit'])if(row[key]!==null&&row[key]!==undefined)row[key]=Number(row[key]);return {data:JSON.parse(JSON.stringify(single?r.rows[0]:r.rows)),error:null};}).then(ok,bad);
  }};return q;
 }};
 const rpc=async(name,args)=>{
  if(name==='project_provider_mode')return false;
  if(name==='project_usage_metered')return false;
  if(name==='mission_selection_assignments')return [args.p_job];
  if(name==='project_worker_request_correction')return (await one('select project_worker_request_correction($1) value',[args.p_target])).value;
  if(name==='project_org_review_token_plan')return (await one('select project_org_review_token_plan($1,$2,$3,$4) p',[args.p_job,args.p_lease,args.p_worker,args.p_tokens])).p;
  assert.equal(name,'project_org_decide');return db.query('select project_org_decide($1,$2,$3)',[args.p_job,args.p_lease,JSON.stringify(args.p_commands)]);
 };
 const load=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>adapter},'@/lib/missions/store':{readMission,rpc}});
 const saved=await readMission(child),reviewJob=saved.jobs.find(j=>j.id===review.id);
 const request=load('@/lib/missions/initial-specification-review-request').initialSpecificationReviewRequest({mission:saved.mission,job:reviewJob},saved.jobs);
 assert.equal(request.stageTokens,24000);
 const contextApi=load('@/lib/projects/management-context');
 const diagnosticNodes=(await db.query('select to_jsonb(n) n from project_organization_nodes n where project_id=$1',[project])).rows.map(r=>r.n);
 const diagnosticBindings=(await db.query('select to_jsonb(b) b from project_organization_assignments b join project_organization_nodes n on n.id=b.node_id where n.project_id=$1',[project])).rows.map(r=>r.b);
 const diagnosticJobs=(await db.query('select to_jsonb(j) j from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1',[project])).rows.map(r=>r.j);
 const selected=contextApi.selectManagementEvidenceIds(diagnosticBindings,diagnosticJobs,[c.director.id,c.coder.id,c.reviewer.id]);
 const diagnosticEvidence=diagnosticJobs.filter(j=>selected.includes(j.id));
 const diagnosticMissionIds=contextApi.pendingWorkerMissionIds(c.director.id,'specification',diagnosticBindings,diagnosticEvidence,diagnosticNodes,diagnosticJobs);
 const diagnosticMissions=(await db.query('select to_jsonb(m) m from agent_missions m where id=any($1::uuid[])',[diagnosticMissionIds])).rows.map(r=>r.m);
 const diagnosticContracts=(await db.query('select to_jsonb(c) c from project_worker_contracts c where project_id=$1',[project])).rows.map(r=>r.c);
 assert.equal(managerClaim.mission.project_evidence.previousMissionId,child);
 assert.deepEqual(Array.from(diagnosticMissionIds),[child]);
 assert.deepEqual(JSON.parse(JSON.stringify(load('@/lib/projects/organization').pendingWorkerCommissioningStage(c.director.id,child,'specification',diagnosticNodes,diagnosticEvidence,diagnosticJobs,diagnosticContracts,diagnosticBindings,diagnosticMissions))),[{assignmentId:review.id,workerId:c.reviewer.id,role:'review'}],'Native first review remains executable regardless of tied historical binding order');
 let counts=0;
 await load('@/lib/projects/organization').executeManagementClaim(managerClaim,async()=>{throw Error('Fixed specification reviewer must not purchase management inference');},async(actual,reference)=>{
  assert.deepEqual(JSON.parse(JSON.stringify(actual)),JSON.parse(JSON.stringify(request)));counts++;
  const body=load('@/lib/missions/initial-review-request').initialReviewCountRequest(actual,reference.model);
  return {inputTokens:9000,...reference,requestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex'),checkedAt:new Date().toISOString()};
 });
 assert.equal(counts,1,'One authenticated sizing request, no management model calls');
 const reviewContract=(await one('select to_jsonb(c) c from project_worker_contracts c where target_assignment=$1',[review.id])).c;
 assert.equal(reviewContract.token_limit,24000);assert.equal(reviewContract.contract.inventory[0].contextChars,Array.from(request.input).length);
 assert.equal((await one('select project_org_schedule($1,$2) s',[project,await leaseProject()])).s,null);
 const reviewClaim=(await one('select claim_mission_work() c')).c;assert.equal(reviewClaim.job.id,review.id);assert.equal(reviewClaim.job.attempts,1);
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[original.job])).n,0);
 const reviewRouting=randomUUID();assert.equal((await one('select reserve_mission_routing_call($1,$2,$3,$4,5174) ok',[review.id,reviewClaim.job.lease,reviewRouting,'openai:gpt-5.3-codex'])).ok,true);await db.query('select finish_mission_call($1,3047)',[reviewRouting]);
 assert.equal((await one('select reserve_mission_call($1,$2,$3,$4,$5) ok',[review.id,reviewClaim.job.lease,randomUUID(),'openai:gpt-5.3-codex',9000+256+request.outputTokens])).ok,true,'Real review request admitted within unchanged 24k stage');
 const final=await snapshot();
 for(const table of ['mission_assignments','agent_missions','mission_calls','project_worker_contracts','project_worker_admissions'])for(const row of before[table]){
  if(table==='mission_assignments'&&[review.id,original.job].includes(row.id)||table==='agent_missions'&&[child,original.mission].includes(row.id))continue;
  assert.deepEqual(final[table].find(x=>(x.id??x.assignment_id)===(row.id??row.assignment_id)),row,table+' prior source and detached manager unchanged');
 }
 assert.deepEqual(final.project_organization_authority,before.project_organization_authority);
 assert.equal((await one('select count(*)::int n from mission_calls where job_id=$1',[compose.id])).n,2,'Completed compose is never rerun');
 await (await import('./assert-specification-correction-commissioning.mjs')).assertSpecificationCorrectionCommissioning(db,{...c,reviewClaim,reviewRouting,readMission,adapter,rpc,candidate});
 console.log('MANAGED_SPECIFICATION_REVIEW_PASS: legacy pointer loss reproduced and fenced; same child and completed candidate preserved; both failed managers retained; ordinary authenticated resume; dynamic evidence and retained findings compatibility; deterministic real review request and native24k grant; zero management inference; reviewer claimed');
}
