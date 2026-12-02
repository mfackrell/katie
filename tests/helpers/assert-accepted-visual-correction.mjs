import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {VISUAL_PROFILES} from '../../scripts/project-visual-check.mjs';

// Extend the real retained-review lifecycle fixture. Historical setup below is
// confined to this disposable savepoint. No external provider is contacted.
export async function assertAcceptedVisualCorrection(db,{project}){
 const one=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
 const install=async file=>{
  const source=readFileSync('supabase/migrations/'+file,'utf8');
  await db.query(source.replace(/^(?:BEGIN|COMMIT);\s*$/gmi,''));
  if(file.startsWith('2026120217'))console.log('VISUAL_NATIVE_IMPORTED',file,createHash('sha256').update(source).digest('hex'));
 };
 const reject=async(action,pattern)=>{
  await db.query('savepoint rejected_visual_renewal');
  try{await assert.rejects(action(),pattern);}finally{await db.query('rollback to savepoint rejected_visual_renewal');await db.query('release savepoint rejected_visual_renewal');}
 };
 await db.query('savepoint accepted_visual_renewal');
 try{
  await db.query('reset role');
  const initial=await one('select * from work_projects where id=$1',[project]);
  const checkpoint=await one('select * from project_package_checkpoint_continuations where project_id=$1',[project]);
  const execution=await one('select * from project_package_execution_receipts where project_id=$1',[project]);
  const oldSettlement=(await one('select project_development_review_settlement($1) value',[checkpoint.assignment_id])).value;
  assert.equal(initial.status,'failed');assert.equal(initial.phase,'assessment');assert.equal(initial.cycles,4);
  assert.equal((await one('select count(*)::int n from project_work_package_attempts where package_id=$1',[checkpoint.package_id])).n,4);
  // Advance only the synthetic checkpoint's wall clock. Preserve its exact
  // relative receipt ordering and verify the original settlement afterward.
  const delta=+new Date(checkpoint.cutoff)-Date.now()+3600000;
  await db.query("set local session_replication_role='replica'");
  const expired=new Date(+new Date(checkpoint.cutoff)-delta);
  for(const table of ['work_projects','project_provider_execution'])await db.query('update '+table+' set deadline=$2 where '+(table==='work_projects'?'id':'project_id')+'=$1',[project,expired]);
  for(const table of ['project_work_packages','project_organization_nodes','project_worker_contracts'])await db.query('update '+table+' set deadline=$2 where project_id=$1',[project,expired]);
  await db.query("update project_worker_contracts set contract=jsonb_set(contract,'{deadline}',to_jsonb($2::timestamptz)) where project_id=$1",[project,expired]);
  await db.query('update project_execution_windows set cutoff=$2,prior_cutoff=$2::timestamptz-interval \'24 hours\',authorized_at=authorized_at-($3::text||\' milliseconds\')::interval where id=$1',[checkpoint.authorization_id,expired,delta]);
  await db.query('update project_package_checkpoint_continuations set cutoff=$2,prior_cutoff=$2,authorized_at=authorized_at-($3::text||\' milliseconds\')::interval where project_id=$1',[project,expired,delta]);
  await db.query('update project_provider_requests set started_at=started_at-($2::text||\' milliseconds\')::interval,resolved_at=resolved_at-($2::text||\' milliseconds\')::interval where project_id=$1',[project,delta]);
  await db.query("update project_events set created_at=created_at-($2::text||' milliseconds')::interval where project_id=$1 and event in('package_checkpoint_authorized','package_checkpoint_final_review_settled')",[project,delta]);
  await db.query("update project_package_corrective_receipts set recorded_at=recorded_at-($1::text||' milliseconds')::interval,checkpoint=jsonb_set(checkpoint,'{providerRequests}',(select jsonb_agg(to_jsonb(q) order by q.started_at,q.id) from project_provider_requests q where q.assignment_id=$2 and q.execution_attempt=$3)) where receipt_id=$4",[delta,checkpoint.assignment_id,oldSettlement.workflowReceipt.run_id.toString(),oldSettlement.receiptId]);
  const used=(await one('select count(*)::int n from agent_missions where project_id=$1',[project])).n;
  assert.ok(used<=116);for(let index=used;index<116;index++)await db.query("insert into agent_missions select (jsonb_populate_record(null::agent_missions,to_jsonb(m)||jsonb_build_object('id',gen_random_uuid(),'status','blocked','project_kind','management','project_evidence','{}'::jsonb))).* from agent_missions m where id=$1",[checkpoint.mission_id]);
  await db.query('update project_package_checkpoint_continuations set renewed_fingerprint=project_org_package_execution_fingerprint(package_id) where project_id=$1',[project]);
  await db.query("set local session_replication_role='origin'");
  assert.equal((await one('select project_development_review_settlement($1) value',[checkpoint.assignment_id])).value.receiptId,oldSettlement.receiptId);
  // Reproduce deployed migration order before installing the new overlays.
  // The older retained-checkpoint fixture intentionally stopped at November28.
  await db.query('set constraints all immediate');
  for(const file of ['20261028150650_project_paused_watchdog.sql','20261029153000_standalone_deleted_scope_history.sql',
   '20261128195400_bind_project_owner_approval_terms.sql','20261128195641_direct_project_commissioning.sql',
   '20261128202503_commissioned_package_initial_approval.sql','20261128203500_direct_package_assessed_closure.sql',
   '20261128204800_ordinary_mission_provider_receipts.sql',
   '20261129000000_project_followup_context.sql','20261129193000_initial_financial_approval_wait.sql',
   '20261129210000_uncommissioned_smart_claim.sql','20261129213000_unstarted_research_management_resume.sql',
   '20261129214000_bound_readonly_smart_context.sql','20261130023000_management_context_preparation_resume.sql',
   '20261130140000_smart_contract_replay.sql','20261130141000_dependency_ready_smart_commissioning.sql',
   '20261130160000_commissioned_research_checkpoint_recovery.sql','20261130203933_worker_resource_admission.sql',
   '20261130221500_worker_commissioning_evidence.sql','20261201003000_worker_request_admission.sql',
   '20261201022000_provider_failure_checkpoint.sql','20261201153000_worker_commitment_accounting.sql',
   '20261201174500_lifecycle_request_admission.sql','20261202150000_local_admission_deadline_continuity.sql',
   '20261202152500_local_admission_watchdog_continuity.sql','20261202160500_worker_allocation_rebalance.sql',
   '20261202161000_deterministic_review_commissioning_resume.sql','20261202164000_delegated_mission_capacity.sql'])await install(file);
  await db.query('set constraints all deferred');
  await install('20261202170000_accepted_assessment_owner_window.sql');
  await install('20261202170000_research_owner_resource_renewal.sql');
  await install('20261202171000_accepted_assessment_execution_guards.sql');
  const snapshot=(await one('select project_org_accepted_assessment_snapshot($1) value',[project])).value;
  assert.ok(snapshot,'Native accepted checkpoint matches the expired, unstarted original assessment');
  // Prior operator receipts carry the same cutoff shifted above. Keep their
  // synthetic checkpoint representation coherent before any new native offer.
  await db.query("set local session_replication_role='replica'");
  await db.query("update project_events set data=jsonb_set(data,'{checkpoint}',$2::jsonb) where project_id=$1 and event in('package_nonbillable_release_transition','package_nonbillable_release_qualified')",[project,snapshot.checkpoint]);
  await db.query("set local session_replication_role='origin'");
  console.log('ACCEPTED_VISUAL_EXPIRED_FIXTURE_READY');
  await install('20261202172000_package_visual_correction_owner_window.sql');
  const owner=execution.owner_id,child='5af9f23a-4746-475b-a7f4-87f19fb9e20a',childWindow=randomUUID();
  await db.query('select create_project_followup($1,$2,$3,$4,$5,$6)',[project,child,'native-child-'+child,initial.actor_id,initial.chat_id,'Synthetic owner-requested improvement of the retained source']);
  assert.equal((await one('select project_followup_source($1) value',[child])).value.sourceProjectId,project);
  const cutoff=new Date(Date.now()+48*3600000).toISOString();
  // A child owner renewal is separately qualified by the research suite. Here
  // seed that immutable external prerequisite, never an original-project grant.
  await db.query("set local session_replication_role='replica'");
  await db.query('update work_projects set deadline=$2 where id=$1',[child,cutoff]);
  await db.query('insert into project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha) select $1,$2,$3,release_sha,decision_id,$4,$5,prior_release_sha from project_execution_windows where id=$6',[childWindow,child,owner,expired,cutoff,checkpoint.authorization_id]);
  await db.query("insert into project_events(project_id,event,data,created_at) values($1,'research_resource_authorization',$2,clock_timestamp())",[child,{ownerId:owner,windowId:childWindow}]);
  await db.query("set local session_replication_role='origin'");
  const gate=await one('select * from project_retest_production_release_gate where project_id=$1',[project]);
  const release='ec'.repeat(20),deployment='dpl_NativeVisualCorrection';
  await db.query("select project_org_retest_set_release_gate($1,$2,$3,'closed',$4)",[project,gate.release_sha,gate.deployment_id,gate.generation]);
  await db.query("select project_org_retest_set_release_gate($1,$2,$3,'active',$4)",[project,release,deployment,Number(gate.generation)+1]);
  const generation=Number((await one('select generation from project_retest_production_release_gate where project_id=$1',[project])).generation);
  const checkedAt=(await one("select (transaction_timestamp()-interval '1 second') value")).value.toISOString();
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const visual={version:1,projectId:project,headSha:initial.verified_sha,contractHash:initial.preview.browserAcceptance.contractHash,
   deploymentId:initial.preview.deploymentId,statusId:initial.preview.statusId,url:initial.preview.url,checkedAt,passed:false,independentReviewRequired:true,
   profiles:VISUAL_PROFILES.map(profile=>({...profile,passed:false,controlsInspected:9,
    issues:[{code:'undiscernible-control',element:'button[data-native-visual-fixture]',detail:'Synthetic fixture: empty board control is invisible.'}],
    screenshot:{file:profile.id+'.jpg',mimeType:'image/jpeg',bytes:4,sha256:hash(profile.id)}}))};
  await db.query('select project_org_package_nonbillable_release_qualify($1,$2,$3,$4,$5)',[project,release,generation,deployment,
   {releaseSha:release,deploymentId:deployment,canonicalAlias:'katie-mu.vercel.app',conclusion:'success',candidateSha:initial.verified_sha,
    additionalPaidInference:0,testedTree:'ee'.repeat(20),pullRequest:'1223',ciRunId:'123456',visualFailure:visual}]);
  const offer=async(who=owner,hours=48)=>(await one('select project_org_package_visual_correction_offer($1,$2,$3,$4) value',[who,project,release,hours])).value;
  const immutable=async()=>{
   const saved={};
   for(const table of ['work_projects','project_provider_execution','project_work_packages','project_worker_contracts','project_organization_nodes',
    'project_package_checkpoint_continuations','project_package_execution_receipts','project_provider_requests','agent_missions','project_runs'])
    saved[table]=(await db.query('select to_jsonb(row) value from '+table+' row where '+(table==='work_projects'?'id':'project_id')+'=$1 order by to_jsonb(row)::text',[project])).rows;
   saved.jobs=(await db.query('select to_jsonb(j) value from mission_assignments j join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by j.id',[project])).rows;
   saved.calls=(await db.query('select to_jsonb(call) value from mission_calls call join mission_assignments j on j.id=call.job_id join agent_missions m on m.id=j.mission_id where m.project_id=$1 order by call.id',[project])).rows;
   saved.attempts=(await db.query('select to_jsonb(a) value from project_work_package_attempts a where package_id=$1 order by attempt',[checkpoint.package_id])).rows;
   return saved;
  };
  const before=await immutable(),displayed=await offer();assert.ok(displayed,'Exact qualified failed screenshots produce an owner offer');
  assert.deepEqual(displayed.visualCorrection.visualFailure,visual);assert.equal(displayed.visualCorrection.usedAttempts,4);
  assert.equal(new Date(displayed.cutoff).toISOString(),cutoff);assert.equal(displayed.visualCorrection.terms.managerInferences,0);
  assert.equal(displayed.visualCorrection.terms.developmentAttempt,5);
  assert.equal(await offer(randomUUID()),null);assert.equal(await offer(owner,72),null);assert.equal(await offer(owner,24),null);
  const authorization=randomUUID(),args=[owner,project,checkpoint.package_id,release,generation,deployment,authorization,displayed.stateHash,displayed.visualCorrection.terms,displayed.cutoff,true];
  const authorize=(values=args)=>one('select project_org_package_checkpoint_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) value',values);
  await db.query('set role service_role');
  for(const [index,value] of [[0,randomUUID()],[2,randomUUID()],[3,'ff'.repeat(20)],[4,generation-1],[7,'0'.repeat(64)],[9,new Date(Date.now()+72*3600000).toISOString()],[10,false]]){
   const altered=[...args];altered[index]=value;await reject(()=>authorize(altered),/Exact signed/);
  }
  await db.query('reset role');assert.deepEqual(await immutable(),before);
  await db.query('set role service_role');const authorized=(await authorize()).value;
  assert.equal(authorized.stage,'authorized');assert.equal(authorized.pendingChildDelivery,true);
  await db.query('reset role');assert.deepEqual(await immutable(),before,'Pending approval changes no original state or historical evidence');
  const pending=(await one('select project_org_package_visual_correction_window($1) value',[project])).value;
  assert.equal(pending.activated,false);assert.equal(pending.sourceCandidateSha,initial.verified_sha);
  assert.equal((await one('select project_org_package_visual_correction_activate($1) value',[project])).value,false);
  assert.deepEqual(await immutable(),before);
  await reject(()=>db.query("update project_events set data='{}' where project_id=$1 and event='package_visual_correction_authorized'",[project]),/immutable/);
  await reject(()=>db.query("delete from project_events where project_id=$1 and event='package_visual_correction_authorized'",[project]),/immutable/);
  await db.query('grant insert on project_events to service_role');await db.query('set role service_role');
  await reject(()=>db.query("insert into project_events(project_id,event,data) values($1,'package_visual_correction_authorized','{}')",[project]),/Authenticated visual/);
  await reject(()=>authorize(),/Exact signed/);await db.query('reset role');
  await db.query('savepoint child_status_alone');
  try{
   await db.query("set local session_replication_role='replica'");await db.query("update work_projects set status='completed' where id=$1",[child]);await db.query("set local session_replication_role='origin'");
   assert.equal((await one('select project_org_package_visual_correction_activate($1) value',[project])).value,false,'A completed label without actual delivered evidence cannot activate original work');
  }finally{await db.query('rollback to savepoint child_status_alone');await db.query('release savepoint child_status_alone');}
  assert.deepEqual(await immutable(),before);
  console.log('ACCEPTED_VISUAL_PENDING_OWNER_NATIVE_PASS');
  await install('20261202173000_visual_correction_execution_guards.sql');
  assert.equal((await one('select project_org_package_checkpoint_live($1) value',[randomUUID()])).value,false,'Missing authority must return false, never SQL NULL');
  assert.equal((await one('select project_org_package_checkpoint_live($1) value',[project])).value,false,'Pending owner receipt cannot reopen the expired original project');
  // Model a separately delivered child, including its saved final assessment.
  // This tests consumption of the prerequisite; child execution has its own
  // ordinary native lifecycle suite and is never simulated in production.
  const childAssessment=randomUUID(),childHead='cd'.repeat(20),childScope='dc'.repeat(32),childResult='Synthetic child delivered after independent assessment.';
  const childPreview={...initial.preview,headSha:childHead,browserAcceptance:{...initial.preview.browserAcceptance,projectId:child,headSha:childHead}};
  await db.query("set local session_replication_role='replica'");
  await db.query("insert into agent_missions select (jsonb_populate_record(null::agent_missions,to_jsonb(m)||jsonb_build_object('id',$2::uuid,'project_id',$3::uuid,'project_kind','assessment','status','completed','result',$4::text,'deadline',$5::timestamptz,'project_evidence','{}'::jsonb))).* from agent_missions m where id=$1",[checkpoint.mission_id,childAssessment,child,childResult,cutoff]);
  await db.query("insert into project_runs select (jsonb_populate_record(null::project_runs,to_jsonb(r)||jsonb_build_object('id',gen_random_uuid(),'project_id',$2::uuid,'mission_id',$3::uuid,'ordinal',1,'kind','assessment','binding','{}'::jsonb,'outcome',$4::jsonb))).* from project_runs r where mission_id=$1",[checkpoint.mission_id,child,childAssessment,{result:childResult,receipt:{projectId:child,verifiedSha:childHead,approvedScopeHash:childScope}}]);
  await db.query("update work_projects set status='completed',phase='assessment',active_mission_id=$2,verified_sha=$3,approved_hash=$4,approval_hash=$4,preview=$5,result=$6,lease=null,lease_until=null where id=$1",[child,childAssessment,childHead,childScope,childPreview,childResult]);
  await db.query("set local session_replication_role='origin'");
  const managementBefore=(await one("select count(*)::int n from agent_missions where project_id=$1 and project_kind='management'",[project])).n;
  const decisionsBefore=(await one('select count(*)::int n from project_organization_decisions where project_id=$1',[project])).n;
  await db.query('set role service_role');
  const resumed=(await one('select claim_work_project() value')).value;
  assert.equal(resumed?.id,project,'Existing scheduler activates the exact pending project only after child delivery');
  assert.equal(resumed.phase,'development');assert.equal(resumed.cycles,4);assert.equal(resumed.milestone_index,0);
  assert.equal(resumed.verified_sha,initial.verified_sha);assert.equal(resumed.token_allowance,600000);assert.equal(resumed.max_missions,124);assert.equal(resumed.max_cycles,5);
  assert.equal((await one('select project_org_schedule($1,$2) value',[project,resumed.lease])).value,null,'Established fifth attempt requires no management inference');
  assert.equal((await one("select finish_work_project($1,$2,'child',$3) value",[project,resumed.lease,{kind:'development',objective:'Correct only the authenticated six-profile visual failures within the retained final contract.',evidence:{}}])).value,true);
  const claim=async()=>(await one('select claim_mission_work_release_epoch($1,$2,$3) value',[release,generation,deployment])).value;
  const fifth=await claim();assert.equal(fifth?.job.role,'development');assert.equal(fifth.mission.project_id,project);
  assert.equal(fifth.mission.project_evidence.visualCorrectionAuthorizationId,authorization);
  assert.deepEqual(fifth.mission.project_evidence.visualCorrectionFindings,visual);
  assert.equal(fifth.mission.project_evidence.visualCorrectionSource,initial.verified_sha);
  assert.equal((await one('select count(*)::int n from project_work_packages where project_id=$1',[project])).n,1);
  const attempt=await one('select * from project_work_package_attempts where mission_id=$1',[fifth.mission.id]);
  assert.equal(attempt.attempt,5);assert.equal(attempt.package_id,checkpoint.package_id);assert.equal(attempt.base_sha,initial.verified_sha);
  const binding=(await one('select binding from project_runs where mission_id=$1',[fifth.mission.id])).binding;
  assert.equal(binding.baseSha,initial.verified_sha);assert.deepEqual(binding.contract,initial.spec.finalContract);
  const nativeTask=(await one('select mission_development_task($1,$2) value',[fifth.job.id,fifth.job.lease])).value;
  assert.equal(nativeTask.id,fifth.job.id);
  assert.ok(nativeTask.initial_input.includes(initial.verified_sha),'The retained accepted candidate reaches actual native input');
  assert.ok(nativeTask.initial_input.includes('undiscernible-control'),'The exact captured failure reaches actual native input');
  assert.ok(nativeTask.initial_input.includes('button[data-native-visual-fixture]'),'The exact failed element reaches actual native input');
  assert.ok(nativeTask.initial_input.includes('Synthetic fixture: empty board control is invisible.'));
  for(const profile of VISUAL_PROFILES)assert.ok(nativeTask.initial_input.includes(profile.id),'All failed visual profiles reach native input: '+profile.id);
  assert.equal((await one('select project_provider_mode($1) value',[project])).value,true,'The fifth job retains the provider-execution mode with zero native automatic repairs');
  assert.equal(new Date((await one('select deadline from project_provider_execution where project_id=$1',[project])).deadline).toISOString(),cutoff);
  assert.equal((await one("select transition_agent_task($1,'start') value",[fifth.job.id])).value.status,'dispatching');
  assert.equal((await one('select claim_project_dispatch($1,$2,$3) value',[fifth.job.id,fifth.job.lease,initial.approved_hash])).value,true);
  assert.equal((await one('select project_provider_dispatch_start($1,$2,$3) value',[fifth.job.id,initial.approved_hash,'654321'])).value,true);
  assert.equal((await one('select project_provider_dispatch_start($1,$2,$3) value',[fifth.job.id,initial.approved_hash,'654322'])).value,false,'Only one native dispatch is authorized');
  for(const operation of ['input-count','inference']){
   const request=randomUUID();
   const values=[fifth.job.id,'654321',request,operation,'b'.repeat(64),initial.approved_hash];
   assert.equal((await one('select project_provider_request($1,$2,$3,$4,$5,$6) value',values)).value,true);
   assert.equal((await one('select project_provider_request($1,$2,$3,$4,$5,$6,$7) value',[...values,'fixture-native-'+operation])).value,true);
  }
  await db.query('reset role');
  const afterDispatch=await immutable();
  for(const key of ['project_worker_contracts','project_organization_nodes','project_package_checkpoint_continuations','project_package_execution_receipts'])assert.deepEqual(afterDispatch[key],before[key],key+' is preserved by the deadline overlay');
  assert.equal((await one("select count(*)::int n from agent_missions where project_id=$1 and project_kind='management'",[project])).n,managementBefore);
  assert.equal((await one('select count(*)::int n from project_organization_decisions where project_id=$1',[project])).n,decisionsBefore);
  console.log('ACCEPTED_VISUAL_FIFTH_DISPATCH_NATIVE_PASS');
  const head='ef'.repeat(20),changedFiles=[{path:binding.allowedPaths[0].endsWith('/')?binding.allowedPaths[0]+'fixture.ts':binding.allowedPaths[0]}];
  const acceptance={version:1,projectId:project,contractHash:binding.contractHash,headSha:head,passed:true,
   checks:binding.contract.scenarios.map(s=>({name:s.name,passed:true,detail:'Synthetic successful native result for admission and closure qualification.'}))};
  const preview={...initial.preview,headSha:head,deploymentId:789,statusId:790,url:'https://correction-abcdef123.vercel.app'+binding.contract.path};delete preview.browserAcceptance;
  const browser={...acceptance,deploymentId:preview.deploymentId,statusId:preview.statusId,url:preview.url,checkedAt:new Date().toISOString()};
  const visualReview={version:1,projectId:project,contractHash:binding.contractHash,headSha:head,manifestHash:'ab'.repeat(32),passed:true,
   profiles:VISUAL_PROFILES.map(profile=>({id:profile.id,passed:true,screenshotSha256:hash('corrected-'+profile.id),reviewImageSha256:hash('corrected-'+profile.id),findings:'Synthetic independent screenshot review of corrected controls.',comparison:null}))};
  const verification={pullRequest:'https://github.com/mfackrell/katie/pull/999999',draft:true,observedHeadSha:head,testedHeadSha:head,reviewedHeadSha:head,
   sourceTreeSha:'ac'.repeat(20),changedFiles,packageDelta:{baseSha:initial.verified_sha,headSha:head,changedFiles},projectAcceptance:acceptance,visualReview,preview};
  const nativeReceipt={version:1,repository:'mfackrell/katie',issue_number:999999,run_id:654321,outcome:'READY',
   checks:{build:'success',test:'true',review:'pass',repair:'skipped',retest:'skipped',final_review:'skipped'},projectAcceptance:acceptance,visualReview,
   pr_url:verification.pullRequest,tested_head_sha:head,reviewed_head_sha:head};
  await db.query('set role service_role');
  const task=(await one('select * from agent_tasks where id=$1',[fifth.job.id]));
  const saved=(await one("select save_project_development_dispatch($1,$2,'ready',$3,$4) value",[fifth.job.id,fifth.job.lease,'Synthetic native workflow result; no real code generation.',{...task.external,issueNumber:999999,prUrl:verification.pullRequest,receipt:nativeReceipt}])).value;
  assert.equal(saved.status,'ready');
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed',null,null) value",[fifth.job.id,fifth.job.lease,{text:'Synthetic native correction passed checks.',external:saved.external,verification}])).value,true);
  const checks=['requirement:assigned-outcome','criterion:1','criterion:2','overall-objective','factual-support','prior-findings'].map(id=>({id,passed:true,evidence:'Synthetic response checks exact approved contract, same-head native result and retained visual findings.'}));
  const deliverable='Synthetic independently assessed correction is complete and retains the approved final contract.';
  const capture=async(active,body)=>{
   const catalog=randomUUID(),request=randomUUID(),requestHash=hash(active.job.id);
   assert.equal((await one("select project_provider_request($1,$2,$3,'model-list',$4) value",[active.job.id,active.job.lease,catalog,requestHash])).value,true);
   assert.equal((await one("select project_provider_request($1,$2,$3,'model-list',$4,null,'fixture-catalog') value",[active.job.id,active.job.lease,catalog,requestHash])).value,true);
   assert.equal((await one("select project_provider_request($1,$2,$3,'inference',$4) value",[active.job.id,active.job.lease,request,requestHash])).value,true);
   assert.equal((await one('select project_org_package_capture_response($1,$2,$3,$4,$5,$6) value',[active.job.id,active.job.lease,request,requestHash,'fixture-response-'+request,{status:'completed',text:JSON.stringify(body),model:'gpt-5.4',output:[],usage:{total_tokens:50}}])).value,true);
   assert.equal((await one("select project_provider_request($1,$2,$3,'inference',$4) value",[active.job.id,active.job.lease,randomUUID(),requestHash])).value,false,'No second paid call for a completed response');
   return request;
  };
  const finishReview=async(missionId)=>{
   const composer=await claim();assert.equal(composer?.mission.id,missionId);assert.equal(composer.job.role,'compose');
   const composeRequest=await capture(composer,{deliverable,composerNotes:''});
   assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed',null,null) value",[composer.job.id,composer.job.lease,{text:deliverable,composerNotes:'',model:'gpt-5.4',sources:[],calculations:[]}])).value,true);
   const reviewer=await claim();assert.equal(reviewer?.mission.id,missionId);assert.equal(reviewer.job.role,'review');assert.notEqual(composer.job.agent_id,reviewer.job.agent_id);
   const reviewRequest=await capture(reviewer,{verdict:'approve',findings:'All original requirements and captured visual corrections are supported.',checks});
   assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','completed','completed',$4) value",[reviewer.job.id,reviewer.job.lease,{verdict:'pass',findings:['All original requirements and captured visual corrections are supported.'],checks,model:'gpt-5.4'},deliverable])).value,true);
   return {composer,reviewer,composeRequest,reviewRequest};
  };
  await finishReview(fifth.mission.id);
  const leaseProject=async()=>{
   await db.query('reset role');const lease=randomUUID();await db.query("update work_projects set lease=$2,lease_until=clock_timestamp()+interval '5 minutes' where id=$1",[project,lease]);await db.query('set role service_role');return lease;
  };
  const advancementLease=await leaseProject();
  const schedule=()=>one('select project_org_schedule($1,$2) value',[project,advancementLease]);
  await db.query('reset role');
  for(const mutation of [
   "update mission_assignments set result=result#-'{verification,visualReview}' where id=$1",
   "update mission_assignments set result=jsonb_set(result,'{verification,testedHeadSha}',to_jsonb(repeat('9',40))) where id=$1",
  ]){
   await db.query('savepoint invalid_correction_evidence');
   try{await db.query(mutation,[fifth.job.id]);assert.equal((await one('select project_org_package_visual_correction_evidence($1) value',[project])).value,null);}
   finally{await db.query('rollback to savepoint invalid_correction_evidence');await db.query('release savepoint invalid_correction_evidence');}
  }
  await db.query('set role service_role');const scheduled=(await schedule()).value;
  if(scheduled!==null){
   await db.query('reset role');
   console.log('VISUAL_CORRECTION_DIAGNOSTIC',JSON.stringify((await one(`select jsonb_build_object(
    'project',(select jsonb_build_object('status',status,'phase',phase,'cycles',cycles,'repository',repository_full_name,'active',active_mission_id) from work_projects where id=$1),
    'package',(select jsonb_build_object('status',status,'manager',manager_id,'worker',worker_id,'writer',writer_id,'reviewer',reviewer_id) from project_work_packages where id=$2),
    'nodes',(select jsonb_agg(jsonb_build_object('id',id,'parent',parent_id,'kind',kind,'status',status,'tools',tools)) from project_organization_nodes where id in(select unnest(array[manager_id,worker_id,writer_id,reviewer_id]) from project_work_packages where id=$2)),
    'jobs',(select jsonb_agg(jsonb_build_object('id',id,'role',role,'status',status,'attempts',attempts,'model',result->>'model')) from mission_assignments where mission_id=$3),
    'independentReview',project_org_package_visual_correction_review($3),
    'task',(select jsonb_build_object('status',status,'repository',repository_full_name,'receipt',external->'receipt') from agent_tasks where id=$4)) value`,[project,checkpoint.package_id,fifth.mission.id,fifth.job.id])).value));
  }
  assert.equal(scheduled,null);await db.query('set role service_role');
  assert.equal((await one('select status from project_work_packages where id=$1',[checkpoint.package_id])).status,'accepted');
  assert.equal((await one("select finish_work_project($1,$2,'advance',$3) value",[project,advancementLease,{head,taskId:fifth.job.id,verification,summary:deliverable}])).value,true);
  assert.equal((await one("select finish_work_project($1,$2,'preview',$3) value",[project,await leaseProject(),preview])).value,true);
  assert.equal((await one("select finish_work_project($1,$2,'browser',$3) value",[project,await leaseProject(),browser])).value,true);
  const current=await one('select * from work_projects where id=$1',[project]);assert.equal(current.phase,'assessment');assert.equal(current.verified_sha,head);
  const visualAcceptance={...visual,headSha:head,deploymentId:preview.deploymentId,statusId:preview.statusId,url:preview.url,checkedAt:new Date().toISOString(),passed:true,
   profiles:VISUAL_PROFILES.map(profile=>({...profile,passed:true,issues:[],controlsInspected:9,screenshot:{file:profile.id+'.jpg',mimeType:'image/jpeg',bytes:4,sha256:hash('corrected-'+profile.id)}}))};
  const evidence={approvedScopeHash:initial.approved_hash,approvedFinalContract:initial.spec.finalContract,preview:current.preview,visualAcceptance,
   finalIntegratedEvidence:{head,taskId:fifth.job.id,verification}};
  assert.equal((await one("select finish_work_project($1,$2,'child',$3) value",[project,await leaseProject(),{kind:'assessment',objective:'Independently assess the final approved software and corrected visuals.',evidence}])).value,true);
  const assessment=(await one('select active_mission_id value from work_projects where id=$1',[project])).value;
  const finalReview=await finishReview(assessment);
  const finalLease=await leaseProject();
  assert.equal((await one('select project_org_schedule($1,$2) value',[project,finalLease])).value,null);
  const completion={result:deliverable,preview,verified_head:head,reviewedMissionId:assessment,
   receipt:{version:1,projectId:project,taskId:fifth.job.id,developmentMissionId:fifth.mission.id,assessmentMissionId:assessment,
    verifiedSha:head,approvedScopeHash:initial.approved_hash,finalContractHash:binding.contractHash,browserAcceptance:browser}};
  const complete=()=>one("select finish_work_project($1,$2,'complete',$3) value",[project,finalLease,completion]);
  await reject(async()=>{await db.query("update mission_assignments set result=jsonb_set(result,'{checks,0,passed}','false') where id=$1",[finalReview.reviewer.job.id]);await complete();},/assessment|visual|Independent|bound/i);
  await reject(async()=>{await db.query("update agent_missions set project_evidence=jsonb_set(project_evidence,'{visualAcceptance,passed}','false') where id=$1",[assessment]);await complete();},/immutable|assessment|visual|Independent|bound/i);
  assert.equal((await complete()).value,true);
  await db.query('reset role');
  const completed=await one('select * from work_projects where id=$1',[project]);assert.equal(completed.status,'completed');assert.equal(completed.cycles,5);
  assert.equal(completed.token_allowance,600000);assert.equal(completed.max_missions,124);assert.equal(completed.max_cycles,5);
  assert.equal((await one("select count(*)::int n from agent_missions where project_id=$1 and project_kind='assessment'",[project])).n,1);
  assert.equal((await one("select count(*)::int n from agent_missions where project_id=$1 and project_kind='management'",[project])).n,managementBefore);
  assert.equal((await one('select count(*)::int n from project_organization_decisions where project_id=$1',[project])).n,decisionsBefore);
  assert.equal((await one('select count(*)::int n from project_work_package_attempts where package_id=$1',[checkpoint.package_id])).n,5);
  const closure=(await one("select data from project_events where project_id=$1 and event='visual_correction_project_accepted'",[project])).data;
  assert.equal(closure.authorizationId,authorization);assert.equal(closure.head,head);assert.equal(closure.additionalManagementInference,0);
  const finalHistory=await immutable();
  for(const key of ['project_worker_contracts','project_organization_nodes','project_package_checkpoint_continuations','project_package_execution_receipts'])assert.deepEqual(finalHistory[key],before[key]);
  for(const key of ['jobs','calls','attempts','project_provider_requests','agent_missions','project_runs'])for(const old of before[key])assert.ok(finalHistory[key].some(row=>JSON.stringify(row)===JSON.stringify(old)),key+' retained historical row');
  assert.equal((await one('select project_development_review_settlement($1) value',[checkpoint.assignment_id])).value.receiptId,oldSettlement.receiptId);
  console.log('ACCEPTED_VISUAL_CORRECTED_DELIVERY_NATIVE_PASS');
 }finally{
  await db.query('rollback to savepoint accepted_visual_renewal');await db.query('release savepoint accepted_visual_renewal');await db.query('DISCARD PLANS');
 }
}
