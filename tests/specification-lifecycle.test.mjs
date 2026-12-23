import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {planRoom} from './helpers/plan-room.mjs';
import {measuring} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {currentGamePlan} from './fixtures/current-game-project.mjs';
const fixture=JSON.parse(readFileSync('tests/fixtures/take-eleven-specification-696.json','utf8'));
const load=modules(),helper=load('@/lib/projects/specification-recovery');
const old=fixture.jobs.find(j=>j.id==='31853738-0216-499c-b708-196b84781e30');
const latest=fixture.jobs.find(j=>j.id==='71e1c739-1088-4ccb-9ecb-9f38147561da');
const revised=fixture.jobs.find(j=>j.role==='revise');
test('real #696 artifacts select the latest usable revised content rather than the stale event composition',()=>{
 const recovery=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective);
 assert.equal(recovery.checkpoint.sourceJobId,latest.id);
 assert.equal(recovery.checkpoint.text,revised.result.text);
 assert.notEqual(recovery.checkpoint.text,old.result.text);
 assert.equal(recovery.priorReviews.length,10);
 assert.match(JSON.stringify(recovery.priorReviews),/B→A|active.player|post.victory/);
 const duplicate={...latest,id:randomUUID(),updated_at:'2026-10-24T00:00:00Z'};
 const again=helper.selectSpecificationRecovery([...fixture.jobs,duplicate],fixture.project.objective);
 assert.equal(again.checkpoint.fullSpecificationHash,recovery.checkpoint.fullSpecificationHash);
 assert.equal(again.fingerprint,recovery.fingerprint,'new job IDs cannot turn equivalent work into progress');
});
test('invalid latest artifact retains diagnostics and falls back to saved valid work without regeneration',()=>{
 const corrupt={...latest,id:randomUUID(),updated_at:'2026-10-24T00:00:00Z',result:{text:'{"name":"broken"}'}};
 const r=helper.selectSpecificationRecovery([...fixture.jobs,corrupt],fixture.project.objective);
 assert.equal(r.checkpoint.text,latest.result.text);assert.equal(r.diagnostics[0].sourceJobId,corrupt.id);
 const only=helper.selectSpecificationRecovery([corrupt],fixture.project.objective);
 assert.equal(only.checkpoint,null);assert.equal(only.hasPriorDraft,true);
});
test('actual accounting preserves 940907 charged, 950000 authorization and 9093 remaining',()=>{
 const charged=fixture.runs.reduce((n,m)=>n+Math.max(m.actual_tokens,m.reserved_tokens),0);
 assert.equal(charged,940907);assert.equal(fixture.project.token_allowance-charged,9093);
 const required=helper.specificationProjectAdmission(true,1);
 assert.equal(required.missionTokens,90000);assert.equal(required.requiredTokens,330000);
 assert.equal(required.requiredMissionSlots,3);
 assert.ok(9093<required.requiredTokens);assert.equal(fixture.runs.length,fixture.project.max_missions);
});
test('full persisted review lineage plus research fits the actual 60000-character SQL envelope through an immutable artifact reference',()=>{
 const r=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective),{text,...reference}=r.checkpoint;
 const evidence={projectProfile:'game',savedSpecificationCheckpoint:reference,
  reviewedResearch:{text:fixture.reviewedResearch.result,reviewedMissionId:fixture.reviewedResearch.reviewedMissionId},
  specificationRecovery:{fingerprint:r.fingerprint,priorReviews:r.priorReviews,diagnostics:r.diagnostics},
  completionContract:{version:1,ownerAgentId:randomUUID(),scopeHash:null,stoppingCondition:'Verify this exact original outcome.'},
  specificationBudget:{version:1,missionTokens:90000,futureTokens:240000,sourceHash:reference.fullSpecificationHash}};
 assert.equal(r.priorReviews.length,10);assert.ok(!('text' in reference));
 assert.ok(load('@/lib/projects/game-evidence').jsonbTextSize(evidence)<60000);
});
function harness(checkpoint=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective).checkpoint){
 const commits=[],modelInputs=[];
 const team=[{id:randomUUID(),config:{instructions:'Specify only the original outcome.'}},{id:randomUUID(),config:{instructions:'Independently review the original outcome.'}}];
 const mission={id:randomUUID(),project_id:fixture.project.id,project_kind:'specification',objective:fixture.project.objective,status:'running',team,
  project_evidence:{projectProfile:'game',savedSpecificationCheckpoint:checkpoint,reviewedResearch:{text:fixture.reviewedResearch.result,reviewedMissionId:fixture.reviewedResearch.reviewedMissionId},
   specificationRecovery:{priorReviews:helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective).priorReviews}}};
 const jobs=[];
 const runtime=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},...planRoom(load),'@/lib/missions/store':{
  readMission:async(id)=>id===mission.id?({mission,jobs}):({mission:{project_id:mission.project_id,project_kind:'specification'},jobs:[latest]}),rpc:async(name,args)=>{assert.equal(name,'commit_mission_work');commits.push(args);return true;}
 }});
 const job=(role,key)=>({id:randomUUID(),mission_id:mission.id,job_key:key,role,agent_id:team[role==='review'?1:0].id,
  instruction:'Preserve original requirements and address the saved independent findings.',status:'running',payload:{},result:null,dependencies:[],attempts:1});
 return {mission,jobs,job,commits,modelInputs,execute:runtime('@/lib/missions/worker').executeClaim,ids:runtime('@/lib/projects/completion').PROJECT_ACCEPTANCE_IDS};
}
test('fresh and rejected game specification calls receive the exact serialization contract without bypassing validation',async()=>{
 for(const retry of [false,true]){
  const h=harness(null),compose=h.job('compose','compose');h.jobs.push(compose);
  if(retry)compose.result={rejectedSpecification:'{"name":"broken"}',specificationValidationFeedback:'schemaVersion/game required'};
  await assert.rejects(h.execute({mission:h.mission,job:compose},async(_,instruction,input)=>{
   assert.match(instruction,/rules = \{schemaVersion:1, game:\{id,title,edition,kind/);
   assert.match(instruction,/expectedState:COMPLETE_JSON_STATE/);
   assert.match(instruction,/Final milestone contract equals finalContract/);
   assert.match(input,/Take Eleven/);
   if(retry)assert.match(input,/schemaVersion\/game required/);
   return {text:'{"name":"broken"}'};
  }),/Invalid game specification/);
  assert.equal(h.commits.length,0,'schema instructions never manufacture a valid candidate or approval');
 }
});
test('schema retry fits counted input and reduced output inside the same stage while protecting future review',async()=>{
 let capacity={authorized:true,remainingTokens:104000,stageRemainingTokens:14000,callsRemaining:8,routingCallsRemaining:8};
 const runtime=modules({'@/lib/missions/store':{rpc:async(name)=>{assert.equal(name,'specification_call_capacity');return capacity;}}});
 const budget=runtime('@/lib/missions/request-budget'),h=harness(null);
 const claim={mission:{...h.mission,project_evidence:{projectProfile:'game',specificationBudget:{version:1}}},job:h.job('compose','compose')};
 assert.equal(await budget.specificationRetryOutputLimit(claim,6500,16000),16000,'first composition unchanged');
 claim.job.result={rejectedSpecification:'saved invalid draft'};
 assert.equal(budget.specificationRoutingOutputFloor(claim,''),6000);
 assert.equal(await budget.specificationRetryOutputLimit(claim,6500,16000),7500);
 await budget.assertSpecificationStageCapacity(claim,14000);
 await assert.rejects(budget.specificationRetryOutputLimit(claim,8500,16000),/reserved tokens|allowance|cannot fit/);
 capacity={...capacity,remainingTokens:95000};
 await assert.rejects(budget.specificationRetryOutputLimit(claim,6500,16000),/reserved tokens|allowance|cannot fit/);
 capacity={...capacity,authorized:false};
 await assert.rejects(budget.specificationRetryOutputLimit(claim,1,16000),/authorized|allowance|cannot fit/);
});
test('live-sized saved candidate is reused with zero inference; current review receives original research and full findings',async()=>{
 const h=harness();const compose=h.job('compose','compose');h.jobs.push(compose);
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('Saved specification must not be regenerated'));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;
 const review=h.job('review','review');h.jobs.push(review);
 await h.execute({mission:h.mission,job:review},async(_,instruction,input)=>{
  h.modelInputs.push(input);assert.ok(input.length<96000);
  assert.match(input,/Take Eleven research brief/);assert.match(input,/post.victory|B→A/);
  assert.equal((input.match(/Server-validated lossless|contractRef and stepsRef resolve/g)??[]).length,1);
  return {text:JSON.stringify({verdict:'approve',findings:'Controlled review checked the actual latest saved specification.',checks:h.ids.map(id=>({id,passed:true,evidence:'Checked source rules, original constraints and current fixture assertions.'}))}),model:'offline-independent-fixture'};
 });
 assert.equal(h.modelInputs.length,1);assert.equal(h.commits.at(-1).p_mission_status,'completed');
 assert.equal(h.commits.at(-1).p_final,JSON.stringify(JSON.parse(latest.result.text)));
});
test('known feedback can revise the saved candidate and fresh final review remains bounded to one repair',async()=>{
 const h=harness({...helper.selectSpecificationRecovery([old],fixture.project.objective).checkpoint});
 const compose=h.job('compose','compose');h.jobs.push(compose);
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('No fresh composition'));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;
 const review=h.job('review','review');h.jobs.push(review);
 const model=async(claim,_,input)=>{
  h.modelInputs.push(input);
  if(claim.job.role==='revise'){
   assert.ok(input.length<96000);assert.match(input,/Next.js/);assert.match(input,/priorReviewFindings/);
   return {text:revised.result.text,model:'offline-revision-fixture'};
  }
  const pass=claim.job.job_key==='review_again';
  return {text:JSON.stringify({verdict:pass?'approve':'revise',findings:pass?'Original feedback is resolved.':'Preserve Next.js and deployment prohibitions; assert A→B→A and all post-win fields.',checks:h.ids.map(id=>({id,passed:pass||id!=='prior-findings',evidence:pass?'Checked corrected fixture assertions.':'Original review feedback remains unresolved.'}))}),model:'offline-review-fixture'};
 };
 await h.execute({mission:h.mission,job:review},model);review.status='completed';review.result=h.commits.at(-1).p_result;
 const revision=h.job('revise','revision');h.jobs.push(revision);
 await h.execute({mission:h.mission,job:revision},model);revision.status='completed';revision.result=h.commits.at(-1).p_result;
 const again=h.job('review','review_again');h.jobs.push(again);await h.execute({mission:h.mission,job:again},model);
 assert.equal(h.modelInputs.length,3);assert.equal(h.commits.at(-1).p_children.length,0);assert.equal(h.commits.at(-1).p_mission_status,'completed');
 const plan=JSON.parse(h.commits.at(-1).p_final),steps=plan.finalContract.scenarios.find(s=>s.name==='b-a-win').steps;
 assert.equal(steps[3].action,'expectText');assert.equal(steps[3].value,'A');
 const after=steps.slice(steps.findLastIndex(s=>s.action==='click')+1);
 assert.deepEqual(after.map(s=>s.value),['0','FINISHED','A','A']);
 assert.match(plan.requirements.join(' '),/Next.js/);
 assert.deepEqual(plan.allowedPaths,JSON.parse(old.result.text).allowedPaths);
});
test('invalid checkpoint blocks instead of silently paying for a blank specification',async()=>{
 const h=harness({status:'unreviewed',text:'{"name":"broken"}'});
 await assert.rejects(h.execute({mission:h.mission,job:h.job('compose','compose')},async()=>assert.fail('No paid regeneration')),/regeneration is not authorized/);
});
test('checkpoint references are hydrated and hash-checked without inference',async()=>{
 const r=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective),{text,...reference}=r.checkpoint;
 const h=harness(reference),compose=h.job('compose','compose');
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('No regeneration'));
 assert.equal(h.commits.at(-1).p_result.text,JSON.stringify(JSON.parse(text)));
});
test('ordinary software specification recovery and full-history independent review fit without repeated evidence',async(t)=>{
 const plan=JSON.parse(revised.result.text);delete plan.game;
 const r=helper.selectSpecificationRecovery([{...revised,result:{text:JSON.stringify(plan)}}],fixture.project.objective);
 const h=harness(r.checkpoint);h.mission.project_evidence.projectProfile='software';
 const compose=h.job('compose','compose');h.jobs.push(compose);
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('No paid ordinary-spec compose'));
 assert.equal(h.commits.at(-1).p_result.text,JSON.stringify(plan));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;
 const review=h.job('review','review');h.jobs.push(review);
 const expected=h.mission.project_evidence.specificationRecovery.priorReviews;
 await h.execute({mission:h.mission,job:review},async(claim,instruction,input)=>{
  h.modelInputs.push(input);
  const payload=JSON.parse(input.split('\nEvidence and candidate:\n')[1]);
  assert.equal(payload.projectEvidence.specificationRecovery,undefined);
  assert.equal(payload.projectEvidence.savedSpecificationCheckpoint,undefined);
  assert.equal(payload.projectEvidence.reviewedResearch.text,fixture.reviewedResearch.result);
  assert.equal(payload.objective,fixture.project.objective);
  assert.deepEqual(JSON.parse(payload.candidate.result.text),plan);
  assert.equal(payload.priorFindings.length,10);
  for(const original of expected){
   const actual=payload.priorFindings.find(r=>r.key===original.sourceJobId);
   assert.deepEqual(actual.findings,original.findings);
   assert.deepEqual(actual.failedChecks,original.failedChecks);
   assert.equal(actual.clarification,original.clarification);
   if(original.summary)assert.equal(actual.summary,original.summary);
  }
  const budget=load('@/lib/missions/request-budget');
  assert.ok(budget.fitsMissionEnvelope(instruction,input,budget.missionInputLimit(claim)));
  assert.ok(input.length<=96000);
  t.diagnostic(`Ordinary specification review: ${input.length} characters, ten historical reviews supplied once.`);
  assert.equal(budget.missionOutputLimit(claim,input),5000);
  assert.equal(budget.missionInputLimit({...claim,job:{...claim.job,role:'compose'}}),48000,'ordinary composition limits are unchanged');
  return {text:JSON.stringify({verdict:'approve',findings:'All retained ordinary-specification findings checked.',checks:h.ids.map(id=>({id,passed:true,evidence:'Checked complete original scope and saved findings.'}))}),model:'offline-independent-fixture'};
 });
 assert.equal(h.modelInputs.length,1);assert.equal(h.commits.at(-1).p_mission_status,'completed');
});
test('ordinary saved specification completes full-history review, bounded revision and final independent review',async(t)=>{
 const original=JSON.parse(old.result.text),fixed=JSON.parse(revised.result.text);delete original.game;delete fixed.game;
 const r=helper.selectSpecificationRecovery([{...old,result:{text:JSON.stringify(original)}}],fixture.project.objective);
 const h=harness(r.checkpoint);h.mission.project_evidence.projectProfile='software';
 const compose=h.job('compose','compose');h.jobs.push(compose);
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('No regenerated specification'));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;
 const calls=[],budget=load('@/lib/missions/request-budget');
 const model=async(claim,instruction,input)=>{
  calls.push(claim.job.job_key);
  assert.ok(budget.fitsMissionEnvelope(instruction,input,budget.missionInputLimit(claim)));
  if(claim.job.role==='revise'){
   const payload=JSON.parse(input);
   assert.equal(payload.projectEvidence.specificationRecovery,undefined);
   assert.equal(payload.projectEvidence.savedSpecificationCheckpoint,undefined);
   assert.equal(payload.projectEvidence.reviewedResearch.text,fixture.reviewedResearch.result);
   for(const historical of h.mission.project_evidence.specificationRecovery.priorReviews){
    assert.deepEqual(payload.priorReviewFindings.find(r=>r.key===historical.sourceJobId).findings,historical.findings);
   }
   assert.ok(input.length>48000,'actual full history requires the recovered revision input allowance');
   assert.equal(budget.missionOutputLimit(claim,input),12000,'a complete plan is written again, however much input is retained');
   assert.equal(budget.specificationRoutingOutputFloor(claim,input),6000);
   t.diagnostic(`Ordinary specification revision: ${input.length} characters, output ceiling 12000.`);
   return {text:JSON.stringify(fixed),model:'offline-revision-fixture'};
  }
  const payload=JSON.parse(input.split('\nEvidence and candidate:\n')[1]);
  assert.equal(payload.projectEvidence.specificationRecovery,undefined);
  assert.equal(payload.priorFindings.filter(r=>r.recovered).length,10);
  const pass=claim.job.job_key==='review_again';
  assert.deepEqual(JSON.parse(payload.candidate.result.text),pass?fixed:original);
  return {text:JSON.stringify({verdict:pass?'approve':'revise',findings:pass?'Saved feedback resolved.':'Preserve Next.js and all deployment prohibitions; assert A→B→A and full post-win state.',checks:h.ids.map(id=>({id,passed:pass||id!=='prior-findings',evidence:pass?'Current repaired candidate checked.':'Retained independent findings require repair.'}))}),model:'offline-review-fixture'};
 };
 for(const [role,key] of [['review','review'],['revise','revision'],['review','review_again']]){
  const job=h.job(role,key);h.jobs.push(job);await h.execute({mission:h.mission,job},model);
  job.status='completed';job.result=h.commits.at(-1).p_result;
 }
 assert.deepEqual(calls,['review','revision','review_again']);
 assert.equal(h.commits.at(-1).p_children.length,0);assert.equal(h.commits.at(-1).p_mission_status,'completed');
 assert.deepEqual(JSON.parse(h.commits.at(-1).p_final),fixed);
 assert.deepEqual(fixed.requirements,JSON.parse(revised.result.text).requirements);
 assert.deepEqual(fixed.allowedPaths,original.allowedPaths);
});
test('oversized ordinary recovery findings stop before inference without deleting saved evidence',async()=>{
 const plan=JSON.parse(revised.result.text);delete plan.game;
 const r=helper.selectSpecificationRecovery([{...revised,result:{text:JSON.stringify(plan)}}],fixture.project.objective);
 const h=harness(r.checkpoint);h.mission.project_evidence.projectProfile='software';
 const compose=h.job('compose','compose');h.jobs.push(compose);
 await h.execute({mission:h.mission,job:compose},async()=>assert.fail('No fresh composition'));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;
 const evidence=h.mission.project_evidence;
 evidence.specificationRecovery.priorReviews.push({sourceJobId:randomUUID(),findings:['Retained additional finding. '.repeat(4000)],failedChecks:[]});
 const saved=JSON.stringify(evidence);
 await assert.rejects(h.execute({mission:h.mission,job:h.job('review','review')},async()=>assert.fail('Oversized review must not dispatch')),e=>e.partial?.reviewContextOverflow===true);
 assert.equal(JSON.stringify(evidence),saved);
});
test('recovery equivalence includes authoritative requirements, not changing reviews or copied job IDs',()=>{
 const r=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective);
 const key=helper.specificationRecoveryKey(r.checkpoint.fullSpecificationHash,fixture.project.objective,fixture.project.clarifications);
 const changedFeedback=helper.selectSpecificationRecovery([...fixture.jobs,{...fixture.jobs.find(j=>j.role==='review'),id:randomUUID(),result:{findings:['New reviewer wording.'],verdict:'changes_requested'}}],fixture.project.objective);
 assert.equal(helper.specificationRecoveryKey(changedFeedback.checkpoint.fullSpecificationHash,fixture.project.objective,fixture.project.clarifications),key);
 assert.notEqual(helper.specificationRecoveryKey(r.checkpoint.fullSpecificationHash,fixture.project.objective+' Explicit user requirement.',fixture.project.clarifications),key);
 assert.notEqual(helper.specificationRecoveryKey(r.checkpoint.fullSpecificationHash,fixture.project.objective,fixture.project.clarifications+' USER CLARIFICATION: PLAYING is the approved phase label.'),key);
});
test('actual project worker permits clarified recovery but blocks identical candidate and authoritative scope',async()=>{
 const p={...fixture.project,id:randomUUID(),profile:'software',active_mission_id:null,status:'running',lease:randomUUID(),milestone_index:0};
 // The findings of every review in this fixture are more than the evidence of one start may hold. The newest review is enough here.
 const review=fixture.jobs.filter(j=>j.role==='review').at(-1),jobs=fixture.jobs.filter(j=>j.role!=='review'||j===review);
 const recovered=helper.selectSpecificationRecovery(jobs,fixture.project.objective);
 const previous={id:randomUUID(),sourceHash:recovered.checkpoint.fullSpecificationHash,recoveryKey:helper.specificationRecoveryKey(recovered.checkpoint.fullSpecificationHash,p.objective,p.clarifications)};
 const calls=[];
 const db={from:table=>{
  const filters=[];const chain={select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(){return this;},order(){return this;},limit(){return this;},returns(){return this;},
   then(resolve){const data=table==='mission_assignments'?jobs:table==='project_events'?[previous].filter(e=>filters.every(([k,v])=>k.startsWith('data->>')?e[k.slice(7)]===v:true)):[];return Promise.resolve({data,error:null}).then(resolve);}};return chain;
 }};
 const runs=[{kind:'specification',mission_id:latest.mission_id},{kind:'research',mission_id:randomUUID()}];
 const runtime=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>measuring(db,p)},
  '@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},
  '@/lib/projects/recovery-budget':{announceBlockedRecoveryResources:async()=>{}},
  '@/lib/projects/store':{projectRpc:async(name,args)=>{if(name==='claim_work_project')return p;if(name==='project_dispatch_recovery_candidates')return [];if(name==='project_followup_source'){assert.equal(args.p_project,p.id);return null;}assert.equal(name,'finish_work_project');calls.push(args);return true;},projectRuns:async()=>runs,
   milestoneEvidence:async()=>[{phase:'research',missionStatus:'completed',result:fixture.reviewedResearch.result,evidence:{}}]}})('@/lib/projects/worker');
 await runtime.runProjectBatch();assert.equal(calls.at(-1).p_action,'block');assert.match(calls.at(-1).p_data.detail,/already attempted/);
 p.clarifications+=' USER CLARIFICATION: PLAYING is the approved phase label.';
 await runtime.runProjectBatch();assert.equal(calls.at(-1).p_action,'child');assert.match(calls.at(-1).p_data.objective,/USER CLARIFICATION/);
 assert.equal(calls.at(-1).p_data.evidence.savedSpecificationCheckpoint.fullSpecificationHash,previous.sourceHash);
 previous.recoveryKey=helper.specificationRecoveryKey(previous.sourceHash,p.objective,p.clarifications);
 await runtime.runProjectBatch();assert.equal(calls.at(-1).p_action,'block');
});
test('checkpoint persistence failures retain their actual failure classification',async()=>{
 const r=helper.selectSpecificationRecovery(fixture.jobs,fixture.project.objective),h=harness(r.checkpoint);
 const runtime=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},...planRoom(load),'@/lib/missions/store':{readMission:async()=>({mission:h.mission,jobs:[]}),rpc:async()=>{throw Error('Checkpoint persistence transport failed');}}});
 await assert.rejects(runtime('@/lib/missions/worker').executeClaim({mission:h.mission,job:h.job('compose','compose')},async()=>assert.fail('No generation')),/Checkpoint persistence transport failed/);
});
test('routing cannot spend the mandatory execution output or future-stage headroom',async()=>{
 let reservedRouting=0;
 const runtime=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>({from:table=>{assert.ok(['benchmark_full_project_bindings','project_continuation_authorizations'].includes(table));const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:null,error:null})};return q;}})},'@/lib/missions/store':{rpc:async(name)=>{
  if(name==='project_provider_mode')return false;
  if(name==='specification_call_capacity')return {authorized:true,remainingTokens:90000,stageRemainingTokens:9000,callsRemaining:8,routingCallsRemaining:8};
  if(name==='reserve_mission_routing_call')reservedRouting++;
  return true;
 }},'@/lib/orchestration/routing':{orchestrationChoices:async(input)=>{await input.accounting.reserve('routing:fixture',5000);assert.fail('Doomed routing must be denied before provider dispatch');}}});
 const h=harness(),claim={mission:{...h.mission,deadline:new Date(Date.now()+3600000).toISOString(),project_evidence:{specificationBudget:{version:1},projectProfile:'game'}},job:h.job('review','review')};
 await assert.rejects(runtime('@/lib/missions/model').missionModel(claim,'Independently review.','Independent assessment:\nlarge specification'),/allowance/);
 assert.equal(reservedRouting,0);
});
test('actual request admission protects required later stages, including provider fallback or retry',async()=>{
 let remaining=90000;
 const budget=modules({'@/lib/missions/store':{rpc:async()=>({authorized:true,remainingTokens:remaining,stageRemainingTokens:40000,callsRemaining:8,routingCallsRemaining:8})}})('@/lib/missions/request-budget');
 const claim={mission:{project_kind:'specification',project_evidence:{specificationBudget:{version:1}}},job:{role:'review',job_key:'review'}};
 await budget.assertSpecificationStageCapacity(claim,24000);
 remaining=65000;await assert.rejects(budget.assertSpecificationStageCapacity(claim,24000),/allowance/);
 claim.job={role:'revise',job_key:'revision'};remaining=50000;
 await assert.rejects(budget.assertSpecificationStageCapacity(claim,40000),/allowance/);
 remaining=90000;await assert.rejects(budget.assertSpecificationStageCapacity(claim,40001),/allowance/);
 claim.job={role:'review',job_key:'review_again'};remaining=24000;await budget.assertSpecificationStageCapacity(claim,24000);
});

test('production Full reserves bounded assessment without increasing project or stage authorizations',()=>{
 const full=helper.specificationProjectAdmission(false,1,60000);
 assert.equal(full.missionTokens,120000);assert.equal(full.futureTokens,180000);assert.equal(full.requiredTokens,300000);
 assert.ok(full.requiredTokens<=350000-31887);
 assert.equal(helper.specificationProjectAdmission(false,1).requiredTokens,360000,'ordinary and staging budgets unchanged');
 assert.equal(helper.specificationProjectAdmission(false,2,60000).requiredTokens,420000,'extra milestones cannot evade headroom');
});

test('production third composition cannot consume protected review allowance even with zero input',async()=>{
 const capacity={authorized:true,remainingTokens:93263,stageRemainingTokens:3263,callsRemaining:10,routingCallsRemaining:10};
 const budget=modules({'@/lib/missions/store':{rpc:async()=>capacity}})('@/lib/missions/request-budget');
 const claim={mission:{project_kind:'specification',project_evidence:{projectProfile:'game',specificationBudget:{version:1}}},job:{role:'compose',result:{rejectedSpecification:'saved draft'}}};
 await assert.rejects(budget.specificationRetryOutputLimit(claim,9138,16000),error=>error.requestedTokens===103138&&/counted input 9138/.test(error.message)&&/protected future stages 88000/.test(error.message));
 await assert.rejects(budget.specificationRetryOutputLimit(claim,0,16000),/cannot fit/);
});
test('separately authorized continuation uses 90K stages and bounded 3K patch output without enlarging old policy',async()=>{
 let capacity={authorized:true,remainingTokens:90000,stageRemainingTokens:30000,callsRemaining:10,routingCallsRemaining:10};
 const budget=modules({'@/lib/missions/store':{rpc:async()=>capacity}})('@/lib/missions/request-budget');
 const claim={mission:{project_kind:'specification',project_evidence:{projectProfile:'game',specificationBudget:{version:2}}},job:{role:'compose',payload:{},result:null}};
 assert.equal(budget.missionOutputLimit(claim,''),10000);
 assert.equal(await budget.specificationRetryOutputLimit(claim,5000,10000),10000);
 await budget.assertSpecificationStageCapacity(claim,15000);
 claim.job.payload.specificationPatchBaseHash='a'.repeat(64);capacity={...capacity,remainingTokens:74000,stageRemainingTokens:14000};
 assert.equal(budget.missionOutputLimit(claim,''),3000);
 assert.equal(budget.specificationRoutingOutputFloor(claim,''),3000);
 assert.equal(await budget.specificationRetryOutputLimit(claim,9000,3000),3000);
 await budget.assertSpecificationStageCapacity(claim,12000);
 await assert.rejects(budget.specificationRetryOutputLimit(claim,12000,3000),/cannot fit/);
 claim.mission.project_evidence.specificationBudget.version=1;delete claim.job.payload.specificationPatchBaseHash;
 assert.equal(budget.missionOutputLimit(claim,''),16000,'original mission allocation remains unchanged');
});

// ---- Which new plans are admitted, and what a contract says about the first screen ----
const contractRules=load('@/lib/projects/contract'),admissionTexts=load('@/lib/projects/specification-admission');
const wordFormat=load('@/lib/projects/game-specification-format').GAME_SPECIFICATION_FORMAT;
const OLD_FORMAT='game.acceptance must have schemaVersion 2, with opponent and positions as the registration format describes';
const NO_FIRST_SCREEN='finalContract.firstscreen must list what has to be visible at once without scrolling, as the registration format describes';
const BELOW_HEADER="firstscreen: #board with cells [8,8] needs 352x352 px; at 844x390 this route leaves 844x334 px below Katie's header. Routes under /project-pilots/ are rendered without the header and sidebar (844x390). Use such a route for the page; when the brief names another route, keep that route leading to the page and say so in the summary.";
const TOO_LARGE='firstscreen: #board with cells [10,10] needs 440x440 px; an iPhone in landscape shows 844x390 px on any route. List the container in which the grid scrolls, without cells, and state the conflict with the brief in the summary; or choose another grid, when the brief names none.';
const OUTSIDE='Scope requires isolated application/source/test paths; dependencies, secrets and deployment configuration need a separate decision. '+contractRules.PLAN_PATH_RULE+' Refused: "config/"';
// The complete and the compact text of a plan, for the two ways a writer returns it.
const written={1:plan=>JSON.stringify(plan),2:plan=>{
 const {contract,...milestone}=plan.milestones[0],{path,firstscreen}=plan.finalContract;assert.deepEqual(contract,plan.finalContract);
 return JSON.stringify({...plan,specificationFormat:'registered-game-v1',finalContract:{path,...(firstscreen?{firstscreen}:{})},milestones:[milestone]});
}};
const earlierPlan=(more={})=>{const f=gameFixture();return {name:'Counter',summary:'A controlled counter',requirements:['Increment and reject invalid actions'],allowedPaths:f.allowedPaths,milestones:[{title:'Complete game',instruction:'Build every approved rule',contract:f.contract}],finalContract:f.contract,game:f.game,...more};};
// The current plan with its page on this route and a board of these cells.
const boardOn=(route,cells)=>{
 const plan=JSON.parse(JSON.stringify(currentGamePlan()).replaceAll('/project-pilots/count-race?','ROUTE?').replaceAll('"path":"/project-pilots/count-race"','"path":"'+route+'"').replaceAll('ROUTE?',route+'?'));
 for(const contract of [plan.finalContract,plan.milestones[0].contract])contract.firstscreen[0].cells=cells;
 return plan;
};
const withoutFirstScreen=plan=>{for(const contract of [plan.finalContract,...plan.milestones.map(m=>m.contract)])delete contract.firstscreen;return plan;};
// One mission worker serves these tests; its stubs read the state of the current test. The queue is kept as the database keeps it.
let current;
const missionWorker=modules({'@/lib/missions/inspection':{workflowInspection:async()=>null},'@/lib/missions/specification-reading':{withRepositoryReading:async claim=>({mission:claim.mission})},...planRoom(load),
 '@/lib/missions/store':{readMission:async()=>({mission:current.mission,jobs:current.jobs}),rpc:async(name,args)=>current.rpc(name,args)}})('@/lib/missions/worker');
function begin({budget=1,role='compose',profile='game',evidence={},saved=null,attempts=0,reviewed}={}){
 const team=['Write the plan.','Review the plan.'].map(instructions=>({id:randomUUID(),config:{instructions}}));
 const mission={id:randomUUID(),project_id:randomUUID(),project_kind:'specification',objective:'ORIGINAL USER OUTCOME: a small game against the computer.',status:'running',team,project_evidence:{projectProfile:profile,specificationBudget:{version:budget},...evidence}};
 const make=(role,key,over)=>({id:randomUUID(),mission_id:mission.id,job_key:key,role,agent_id:team[role==='review'?1:0].id,instruction:'Write the complete plan.',status:'completed',payload:{},result:null,detail:null,dependencies:[],attempts:1,lease:randomUUID(),...over});
 const job=make(role,role==='revise'?'revision':'compose',{status:'queued',attempts,result:saved});
 const jobs=role==='revise'?[make('compose','compose',{result:{text:JSON.stringify(reviewed)}}),make('review','review',{result:{verdict:'changes_requested',findings:['State the reload behaviour.'],checks:[]}}),job]:[job];
 const run={mission,job,jobs,commits:[],requests:[],async rpc(name,args){
  if(name==='claim_mission_work'){if(job.status!=='queued')return null;job.attempts++;job.status='running';job.lease=randomUUID();return structuredClone({mission,job});}
  if(name==='commit_mission_work'){run.commits.push(args);job.status=args.p_status;job.result=JSON.parse(JSON.stringify(args.p_result));job.detail=args.p_result.detail??null;if(args.p_mission_status)mission.status=args.p_mission_status;}
  return true;
 },
 /** One pass of the worker. `write` answers the request of the writer; without it no model may be called. */
 async pass(write){
  current=run;const before=run.commits.length,log=console.error;console.error=()=>{};
  try{await missionWorker.runMissionBatch(async(claim,instruction,input)=>{run.requests.push({instruction,input});assert.ok(write,'No model call may be made');return {text:write(claim,input),model:'fixture',sources:[],calculations:[]};});}finally{console.error=log;}
  assert.equal(run.commits.length,before+1,'One pass commits one outcome');return run.commits.at(-1);
 }};
 return run;
}
const edits=(...list)=>JSON.stringify({edits:list.map(([before,after])=>({before,after})),composerNotes:''});
const patched=claim=>Boolean(claim.job.payload.specificationPatchBaseHash);
const accepted=(done,plan)=>{assert.equal(done.p_status,'completed',done.p_result.detail);assert.equal(done.p_mission_status,null,'An admitted plan still needs its independent review');assert.deepEqual(JSON.parse(done.p_result.text),plan);};
const refused=(done,feedback)=>{assert.equal(done.p_status,'queued');assert.equal(done.p_mission_status,null);assert.deepEqual(done.p_children,[]);assert.equal(done.p_final,null);assert.equal(done.p_result.text,undefined);assert.equal(done.p_result.specificationValidationFeedback,feedback);assert.equal(done.p_result.detail,('Invalid game specification: '+feedback).slice(0,600));};

test('a new game draft in the earlier format is refused with all it lacks in one message, and its writer reads that',async()=>{
 for(const budget of [1,2]){
  // The finding of the validator stands beside those of the admission.
  const outside=earlierPlan({allowedPaths:['config/']});
  const run=begin({budget}),feedback=[OLD_FORMAT,NO_FIRST_SCREEN,OUTSIDE].join('; ');
  refused(await run.pass(()=>written[budget](outside)),feedback);
  const second=await run.pass(claim=>patched(claim)?edits(['"config/"',JSON.stringify(earlierPlan().allowedPaths[0])]):written[budget](currentGamePlan()));
  const data=JSON.parse(run.requests[1].input);
  assert.equal(data.validation??data.rejectedDraft.currentValidation,feedback);assert.equal(data.validation??data.specificationValidationFeedback,feedback);
  if(budget===1)accepted(second,currentGamePlan());
  else refused(second,OLD_FORMAT+'; '+NO_FIRST_SCREEN); // An edit that leaves the format as it is answers one finding of three.
 }
 // A draft in the current format that lacks only its first screen is complete with one edit.
 const run=begin({budget:2}),plan=currentGamePlan(),{path,firstscreen}=plan.finalContract;
 refused(await run.pass(()=>written[2](withoutFirstScreen(currentGamePlan()))),NO_FIRST_SCREEN);
 accepted(await run.pass(()=>edits(['"finalContract":'+JSON.stringify({path}),'"finalContract":'+JSON.stringify({path,firstscreen})])),plan);
 // An empty list says as little as none.
 for(const list of [[],null]){const empty=currentGamePlan();for(const c of [empty.finalContract,empty.milestones[0].contract])c.firstscreen=list;const done=await begin().pass(()=>written[1](empty));assert.ok(done.p_result.specificationValidationFeedback.startsWith(NO_FIRST_SCREEN+'; '));}
});
test('a first screen that no layout can fit is refused at each of three attempts with its numbers and the way out; the job then fails without a question',async()=>{
 let run;
 for(const budget of [1,2]){
  run=begin({budget});const plan=boardOn('/count-race',[8,8]);
  for(const attempt of [1,2,3]){
   const done=await run.pass(claim=>patched(claim)?edits(['"summary":"','"summary":"Again. ']):written[budget]({...plan,summary:plan.summary+' '+attempt}));
   assert.equal(run.job.attempts,attempt);assert.equal(run.requests.length,attempt);
   assert.equal(done.p_result.specificationValidationFeedback,BELOW_HEADER,'The same text every time');assert.equal(done.p_result.detail,'Invalid game specification: '+BELOW_HEADER);
   assert.equal(done.p_status,attempt<3?'queued':'failed');assert.equal(done.p_mission_status,attempt<3?null:'blocked');assert.deepEqual(done.p_children,[]);assert.equal(done.p_result.clarification,undefined);
  }
  accepted(await begin({budget}).pass(()=>written[budget](boardOn('/project-pilots/count-race',[8,8]))),boardOn('/project-pilots/count-race',[8,8]));
  refused(await begin({budget}).pass(()=>written[budget](boardOn('/project-pilots/count-race',[10,10]))),TOO_LARGE);
  refused(await begin({budget}).pass(()=>written[budget]({...boardOn('/count-race',[8,8]),allowedPaths:['config/']})),BELOW_HEADER+'; '+OUTSIDE);
 }
 // The project reads the failed job as it reads any refused plan: it blocks with the text and asks its owner nothing.
 const calls=[],p={...fixture.project,profile:'game',active_mission_id:run.mission.id,status:'running',lease:randomUUID(),milestone_index:0,spec:null,approved_hash:null,approval_hash:null};
 const project=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>measuring({from:()=>assert.fail('Nothing else is read')},p)},'@/lib/projects/specialist-dispatch':{runSpecialistResourceBatch:async()=>{}},'@/lib/projects/recovery-budget':{announceBlockedRecoveryResources:async()=>{}},
  '@/lib/missions/store':{readMission:async()=>({mission:run.mission,jobs:run.jobs}),rpc:async()=>null},
  '@/lib/projects/store':{projectRpc:async(name,args)=>{if(name==='claim_work_project')return p;if(name==='project_dispatch_recovery_candidates')return [];calls.push({name,args});return name==='finish_work_project'?true:null;},projectRuns:async()=>[],milestoneEvidence:async()=>[]}})('@/lib/projects/worker');
 assert.equal(p.phase,'specification');await project.runProjectBatch();
 const ends=calls.filter(c=>c.name==='finish_work_project');assert.deepEqual(ends.map(c=>c.args.p_action),['block']);assert.ok(ends[0].args.p_data.detail.includes('Invalid game specification: '+BELOW_HEADER));
});
test('a position is opened at the page of the final contract, because no other route is known to pass it on',async()=>{
 const HOME='/project-pilots/race',moved=(...paths)=>{const plan=currentGamePlan();for(const c of [plan.finalContract,plan.milestones[0].contract]){c.path=HOME;c.scenarios[1].steps.splice(0,1,...paths.map(path=>({action:'goto',path})));}plan.game.acceptance.scenarios[3].steps=plan.finalContract.scenarios[1].steps;return plan;};
 const told=paths=>'scenario browser-over opens a position at '+paths+'; only the page at finalContract.path, '+HOME+', starts in one: open it there';
 for(const budget of [1,2]){
  refused(await begin({budget}).pass(()=>written[budget](moved('/project-pilots/count-race?position=over','/count-race?position=over','/project-pilots/count-race?position=over'))),told('/project-pilots/count-race, /count-race'));
  // Another route may lead to the page, and the page itself may be written in another way.
  for(const paths of [[HOME+'?position=over'],['/count-race',HOME+'/?position=over'],['/count-race?sound=off',HOME+'?sound=off&position=over']]){const plan=moved(...paths);accepted(await begin({budget}).pass(()=>written[budget](plan)),plan);}
 }
});
test('what refuses a draft can always be saved, also when it quotes half an emoji or is cut inside one',async()=>{
 const listing=selectors=>{const plan=currentGamePlan();for(const c of [plan.finalContract,plan.milestones[0].contract])c.firstscreen=selectors.map(selector=>({selector,cells:[30,30]}));return plan;};
 // The two cuts, after 600 and after 2,000 characters, both fall into the emojis. One of the two lengths would halve an emoji,
 // which is then left out.
 const cuts=[],dice=[1,2,3,4].map(i=>'#e'+i+'\u{1f3b2}'.repeat(200));
 for(const plan of [listing(['#half\ud83d']),...[100,101].map(n=>listing(['#'+'x'.repeat(n),...dice]))]){
  const {p_result:{detail,specificationValidationFeedback:finding}}=await begin().pass(()=>JSON.stringify(plan));
  assert.ok(finding.startsWith('firstscreen: '+plan.finalContract.firstscreen[0].selector.toWellFormed()+' with cells [30,30] needs 1320x1320 px'));assert.ok(detail.startsWith('Invalid game specification: firstscreen: '));
  if(plan.finalContract.firstscreen.length>1){cuts.push([detail.length,finding.length]);for(const text of [detail,finding])assert.match(text,/\u{1f3b2}$/u,'the cut falls into the emojis');}
  for(const text of [detail,finding])assert.equal(text.isWellFormed(),true,'PostgreSQL stores no half character');
 }
 assert.deepEqual([0,1].map(i=>cuts.map(lengths=>lengths[i]).sort()),[[599,600],[1999,2000]]);
});
test('a saved composition in the earlier format is still committed; a saved rejected draft in it is written again',async()=>{
 const text=written[1](earlierPlan());
 for(const budget of [1,2]){
  const composition=begin({budget,evidence:{savedSpecificationCheckpoint:{status:'unreviewed',text}}}),done=await composition.pass();
  accepted(done,earlierPlan());assert.equal(done.p_result.recovery.kind,'saved_composition_checkpoint');
  const draft=begin({budget,attempts:1,saved:{rejectedSpecification:written[budget](earlierPlan()),specificationValidationFeedback:'An older finding'}});
  const back=await draft.pass(claim=>patched(claim)?edits(['"name":"Counter"','"name":"Second counter"']):written[1](currentGamePlan())),data=JSON.parse(draft.requests[0].input);
  assert.equal(data.validation??data.rejectedDraft.currentValidation,OLD_FORMAT+'; '+NO_FIRST_SCREEN,'The request names what refuses the draft now');
  if(budget===1)accepted(back,currentGamePlan());else refused(back,OLD_FORMAT+'; '+NO_FIRST_SCREEN);
 }
 // A refusal of any length reaches the writer of an edit cut at the place where it is cut when it is saved.
 const wordy=currentGamePlan();wordy.requirements=Array.from({length:30},(_,i)=>(i+' ').padEnd(501,'x'));
 const draft=begin({budget:2}),saved=(await draft.pass(()=>JSON.stringify(wordy))).p_result.specificationValidationFeedback;assert.equal(saved.length,2000);
 await draft.pass(()=>edits(['"name":"Count race"','"name":"Second race"']));assert.equal(JSON.parse(draft.requests[1].input).validation,saved);
});
test('a plan that carries on a version 1 plan may keep that version, and no other game plan may',async()=>{
 // The evidence of a follow-up is built as the project worker builds it, from the retained source of the project before.
 const {projectFollowupPlanningEvidence}=modules({'@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>assert.fail('Nothing is read')}})('@/lib/projects/followup');
 // The worker takes the longest form that has room, so every one of them has to name the version.
 const after=spec=>projectFollowupPlanningEvidence({sourceProjectId:randomUUID(),requestedChange:'Add an export',acceptedOriginal:true,verifiedSource:true,source:{status:'completed',objective:'A small game',clarifications:'',spec,verifiedSha:'a'.repeat(40)}},'Another wording.').map(priorProject=>({priorProject}));
 assert.ok(after(earlierPlan()).length>2);
 for(const budget of [1,2]){
  const write=written[budget],kept=earlierPlan({summary:'The counter with an export'});
  for(const evidence of after(earlierPlan()))accepted(await begin({budget,evidence}).pass(()=>write(kept)),kept);
  for(const evidence of [...after(currentGamePlan()),...after(null)])refused(await begin({budget,evidence}).pass(()=>write(kept)),OLD_FORMAT+'; '+NO_FIRST_SCREEN);
  const [evidence]=after(earlierPlan());
  // A plan in the current format is complete, whatever it follows, and no plan lists a first screen that cannot exist.
  accepted(await begin({budget,evidence}).pass(()=>write(currentGamePlan())),currentGamePlan());
  refused(await begin({budget,evidence}).pass(()=>write(withoutFirstScreen(currentGamePlan()))),NO_FIRST_SCREEN);
  const listed=cells=>{const plan=earlierPlan();plan.finalContract.firstscreen=[{selector:'#count',cells}];return plan;};
  accepted(await begin({budget,evidence}).pass(()=>write(listed([3,3]))),listed([3,3]));
  // Version 1 has no positions: there the word is a query like any other.
  const other=earlierPlan();other.game.acceptance.scenarios[1].steps.unshift({action:'goto',path:'/elsewhere?position=1'});accepted(await begin({budget,evidence}).pass(()=>write(other)),other);
  refused(await begin({budget,evidence}).pass(()=>write(listed([8,8]))),BELOW_HEADER.replace('#board','#count'));
  // A revision repairs the plan it was given, in the format that plan has.
  const revised=earlierPlan({summary:'A controlled counter that reloads'}),answer=claim=>patched(claim)?edits(['A controlled counter','A controlled counter that reloads']):write(revised);
  accepted(await begin({budget,role:'revise',reviewed:earlierPlan()}).pass(answer),revised);
  if(budget===1)refused(await begin({budget,role:'revise',reviewed:currentGamePlan()}).pass(answer),OLD_FORMAT+'; '+NO_FIRST_SCREEN);
 }
});
test('a contract asserts every element of its first screen, and the last milestone carries that of the final contract',()=>{
 const {validateProjectPlan}=contractRules,contracts=plan=>[plan.finalContract,...plan.milestones.map(m=>m.contract)];
 const unasserted=selector=>`firstscreen selector ${selector} is not asserted: add an expectVisible or expectText step with exactly this selector`,differs="the last milestone's contract must carry the same firstscreen as finalContract";
 assert.deepEqual(validateProjectPlan(currentGamePlan()),currentGamePlan());
 const change=(edit,message)=>{const plan=currentGamePlan();edit(plan);assert.throws(()=>validateProjectPlan(plan),{message});};
 change(plan=>contracts(plan).forEach(c=>c.firstscreen.push({selector:'#status'})),unasserted('#status'));
 // A click names an element and asserts nothing, and another spelling of a selector is another selector.
 change(plan=>contracts(plan).forEach(c=>c.firstscreen.push({selector:'#add-one'},{selector:'div#board'})),unasserted('#add-one')+'; '+unasserted('div#board'));
 change(plan=>{delete plan.milestones[0].contract.firstscreen;},differs);
 change(plan=>{plan.milestones[0].contract.firstscreen[0].cells=[5,2];},differs);
 change(plan=>{delete plan.finalContract.firstscreen;},differs);
 // Contracts that differ in their steps, too, are refused as before, and every finding stands in the one message.
 const other=/^Final milestone must execute the entire final acceptance contract$/;
 change(plan=>{delete plan.milestones[0].contract.firstscreen;plan.milestones[0].contract.scenarios.pop();},other);
 change(plan=>{contracts(plan).forEach(c=>c.firstscreen.push({selector:'#status'}));plan.allowedPaths=['config/'];},new RegExp('^'+unasserted('#status')+'; Scope requires isolated'));
 // Half an emoji is said alone: a finding that quotes it could not be stored either.
 change(plan=>contracts(plan).forEach(c=>c.firstscreen.push({selector:'#half\ud83d'})),/^Specification contains a null character or half of a surrogate pair \(a broken emoji\), which no database can store; remove it$/);
 // An earlier milestone needs no first screen. If it names one, the same rule holds for it.
 const staged=currentGamePlan(),first={title:'Board',instruction:'Build the board',contract:{path:'/project-pilots/count-race',scenarios:[{name:'shown',steps:[{action:'expectVisible',selector:'#board'}]}]}};
 staged.milestones.unshift(first);assert.equal(validateProjectPlan(staged).milestones.length,2);
 first.contract.firstscreen=[{selector:'#count'}];assert.throws(()=>validateProjectPlan(staged),{message:unasserted('#count')});
 first.contract.firstscreen=[{selector:'#board'}];assert.equal(validateProjectPlan(staged).milestones[0].contract.firstscreen.length,1);
});
test('both validators of a contract accept and refuse the same first screens',async()=>{
 const {validateContract}=await import('../scripts/project-context.mjs');
 const valid=check=>{try{check();return true;}catch{return false;}},entries=n=>Array.from({length:n},(_,i)=>({selector:'#e'+i}));
 const cases=[[undefined,true],[entries(1),true],[entries(8),true],[[{selector:'#a',cells:[1,1]}],true],[[{selector:'#a',cells:[40,40]}],true],[[{selector:'a'.repeat(500)}],true],[[{selector:'body main'}],true],
  [[],false],[null,false],[{},false],['#a',false],[entries(9),false],[[...entries(2),...entries(1)],false],[[{selector:''}],false],[[{selector:'  '}],false],[[{selector:'#a\n'}],false],[[{selector:'a'.repeat(501)}],false],[[{}],false],[['#a'],false],[[{selector:'#a',name:'Board'}],false],
  ...['*','html','body',':root','HTML',' body '].map(selector=>[[{selector}],false]),
  ...[null,[],[8],[8,8,8],[0,8],[8,41],[1.5,2],['8',8],'8x8',{columns:8,rows:8}].map(cells=>[[{selector:'#a',cells}],false])];
 for(const [firstscreen,expected] of cases){
  const contract={path:'/page',scenarios:[{name:'a',steps:[{action:'expectVisible',selector:'#a'}]}],...(firstscreen===undefined?{}:{firstscreen})},shown=JSON.stringify(firstscreen);
  assert.equal(valid(()=>validateContract(contract)),expected,'verifier: '+shown);assert.equal(contractRules.browserContract.safeParse(contract).success,expected,'plan: '+shown);
 }
});
test('the refusal of a first screen is right for every grid: its worst window is a phone, and the named way out exists',async()=>{
 const {MATRIX_PROFILES,firstScreenFeasibility,firstScreenArea}=await import('../scripts/project-visual-check.mjs');
 const findings=(path,cells)=>admissionTexts.draftFindings(JSON.stringify({finalContract:{path,firstscreen:[{selector:'#grid',cells}]}}),{game:false,follows:[]});
 let framed=0,none=0;
 for(let columns=1;columns<=40;columns++)for(let rows=1;rows<=40;rows++)for(const path of ['/grid','/project-pilots/grid']){
  const [misfit]=firstScreenFeasibility({path,firstscreen:[{selector:'#grid',cells:[columns,rows]}]});if(!misfit)continue;
  const profile=MATRIX_PROFILES.find(p=>p.id===misfit.profile);assert.equal(profile.isMobile,true);assert.deepEqual(misfit.viewport,firstScreenArea('/project-pilots/grid',profile));
  if(misfit.frameFreeFits){framed++;assert.equal(path,'/grid');assert.ok(profile.width>profile.height);assert.equal(misfit.available.width,profile.width,'Only the header is in the way');assert.deepEqual(findings('/project-pilots/grid',[columns,rows]),[]);}
  else none++;
  if(columns%8===0&&rows%4===0){const [text]=findings(path,[columns,rows]);assert.match(text,misfit.frameFreeFits?/below Katie's header\. Routes under \/project-pilots\//:profile.width>profile.height?/an iPhone in landscape shows/:/an iPhone held upright shows/);}
 }
 assert.ok(framed>0&&none>0);
 // Several grids are named together, each once, and the way out is told once.
 const contract={path:'/grid',firstscreen:[{selector:'#board',cells:[8,8]},{selector:'#hand',cells:[8,8]},{selector:'#status'}]};
 const both=admissionTexts.draftFindings(JSON.stringify({finalContract:contract,milestones:[{contract},{contract}]}),{game:false,follows:[]});
 assert.deepEqual(both,[BELOW_HEADER,"firstscreen: #hand with cells [8,8] needs 352x352 px; at 844x390 this route leaves 844x334 px below Katie's header."]);
 // An earlier milestone is coded and judged with its own first screen, also when that of the final contract fits.
 assert.deepEqual(admissionTexts.draftFindings(JSON.stringify({finalContract:{path:'/grid',firstscreen:[{selector:'#status'}]},milestones:[{contract:{path:'/grid',firstscreen:[{selector:'#board',cells:[8,8]}]}},{contract:{path:'/grid',firstscreen:[{selector:'#status'}]}}]}),{game:false,follows:[]}),[BELOW_HEADER]);
 assert.deepEqual(admissionTexts.draftFindings('{"name":',{game:true,follows:[]}),[],'A text that cannot be read is left to the validator');
});
test('a contract on a page of the workspace goes back to its writer before anything is coded: the check sees only the sign-in gate there',async()=>{
 const {requiresKatieWorkspaceSession,WORKSPACE_ROOTS}=load('@/lib/standalone-accounting/session-routes');
 const contract=(path,...then)=>({path,scenarios:[{name:'shown',steps:[...then.map(path=>({action:'goto',path})),{action:'expectVisible',selector:'#marker'}]}]});
 const foundIn=(repository,contracts)=>admissionTexts.draftFindings(JSON.stringify({finalContract:contracts.at(-1),milestones:contracts.map(contract=>({contract}))}),{game:false,follows:[],repository});
 const found=contracts=>foundIn('mfackrell/katie',contracts);
 const text=(...pages)=>'the browser contract opens '+pages.join(', ')+'. '+admissionTexts.workspacePageRule('mfackrell/katie');
 for(const path of ['/',...WORKSPACE_ROOTS]){
  assert.ok(requiresKatieWorkspaceSession(path),path);assert.deepEqual(found([contract(path)]),[text(path)]);
  assert.deepEqual(found([contract(path==='/'?'/?tab=1':path+'/one/?tab=1')]),[text(path==='/'?'/':path+'/one')],'below '+path);
 }
 assert.match(text('/'),/opens \/\. Katie's workspace \(\/, \/agents, \/conversations, .*\/work and what lies below them\) opens only inside a session\./);
 // Every contract and every address counts, each page is named once, and a page that opens without a session is nobody's concern.
 assert.deepEqual(found([contract('/notes','/developer'),contract('/notes','/work/','/','/developer')]),[text('/work','/','/developer')]);
 for(const path of ['/notes','/project-pilots/notes','/workshop','/agents-guide','/milestone-3-tic-tac-toe'])assert.deepEqual(found([contract(path,path+'?again=1')]),[],path);
 // Another repository has pages of its own, and what is not known is not refused.
 for(const repository of ['mfackrell/other',undefined,null])assert.deepEqual(foundIn(repository,[contract('/')]),[]);
 assert.deepEqual(foundIn('Mfackrell/Katie',[contract('/')]),[text('/')]);

 // The writer reads the reason with its draft, and the next draft passes.
 const plan=path=>({name:'Intake',summary:'Reads a request',requirements:['A request is read'],allowedPaths:['app/notes/'],milestones:[{title:'Intake',instruction:'Read the request',contract:contract(path)}],finalContract:contract(path)});
 const repositoryReading={repository:'mfackrell/katie',sha:'a'.repeat(40),observedAt:'2026-12-23T00:00:00Z',limitations:[],files:[]};
 const run=begin({profile:'software',evidence:{repositoryReading}});let done=await run.pass(()=>JSON.stringify(plan('/')));
 assert.equal(done.p_status,'queued');assert.equal(done.p_result.specificationValidationFeedback,text('/'));
 assert.ok(run.requests[0].instruction.includes(admissionTexts.workspacePageRule('mfackrell/katie')),'It hears the rule before its first draft');
 done=await run.pass((claim,input)=>{assert.ok(input.includes('the browser contract opens /'));return JSON.stringify(plan('/notes'));});accepted(done,plan('/notes'));
 // Without a reading nobody knows the repository: the plan is left to its reviewer, as before.
 const unknown=begin({profile:'software'});accepted(await unknown.pass(()=>JSON.stringify(plan('/'))),plan('/'));
 assert.ok(!unknown.requests[0].instruction.includes("Katie's workspace"));
});
test('a plan that is no game may list a first screen, and the format of its writer does not demand one',async()=>{
 const contract={path:'/notes',scenarios:[{name:'add',steps:[{action:'expectVisible',selector:'#board'}]}],firstscreen:[{selector:'#board',cells:[3,3]}]};
 const plan={name:'Notes',summary:'A notes page',requirements:['Add a note'],allowedPaths:['app/notes/'],milestones:[{title:'Notes',instruction:'Build the notes page',contract}],finalContract:contract};
 accepted(await begin({profile:'software'}).pass(()=>JSON.stringify(plan)),plan);
 contract.firstscreen[0].cells=[8,8];const done=await begin({profile:'software'}).pass(()=>JSON.stringify(plan));
 assert.equal(done.p_status,'queued');assert.equal(done.p_result.detail,'Invalid project specification: '+BELOW_HEADER);
 const {zodTextFormat}=await import('openai/helpers/zod'),format=zodTextFormat(contractRules.projectPlanOutput,'project_specification');
 assert.doesNotMatch(JSON.stringify(format),/firstscreen/);
 const objects=node=>node&&typeof node==='object'?[...(node.properties?[node]:[]),...Object.values(node).flatMap(objects)]:[];
 assert.ok(objects(format.schema).length>5);for(const object of objects(format.schema))assert.deepEqual([...object.required].sort(),Object.keys(object.properties).sort());
 // This is the format its writer is sent.
 const sent=[],client={post:async()=>({input_tokens:900}),responses:{create:async request=>{sent.push(request);return {id:'response',status:'completed',output_text:JSON.stringify(plan),output:[],usage:{total_tokens:1000}};}}};
 const {missionModel}=modules({'@/lib/orchestration/bounded-provider':{boundedProvider:()=>client,boundedModelSupported:()=>true},'@/lib/orchestration/routing':{orchestrationChoices:async()=>[{provider:{name:'openai'},modelId:'fixture',reasoning:'Only choice'}],orchestrationFailure:async()=>'request'},
  '@/lib/data/supabase/admin':{getSupabaseAdminClient:()=>assert.fail('There is no project to read')},'@/lib/missions/store':{rpc:async()=>true}})('@/lib/missions/model');
 const writer={id:randomUUID(),config:{instructions:'Write the plan.'}},mission={id:randomUUID(),project_id:null,project_kind:'specification',project_evidence:{projectProfile:'software'},objective:'A notes page',team:[writer],deadline:new Date(Date.now()+3600000).toISOString()};
 const written=await missionModel({mission,job:{id:randomUUID(),mission_id:mission.id,agent_id:writer.id,role:'compose',instruction:'Write the plan.',lease:randomUUID(),lease_until:new Date(Date.now()+600000).toISOString(),payload:{}}},'Write the plan.','{}');
 assert.deepEqual(JSON.parse(written.text),plan);assert.deepEqual(sent.map(request=>JSON.stringify(request.text.format)),[JSON.stringify(format)]);
});
test('a stored version 1 plan is read, hashed and shown as before',()=>{
 for(const [job,hash,characters] of [[old,'764c4f98233c25e818524c3f6b13f4d76e0ae59058b200e9740db092e15135dc',18625],[latest,'857f718d9e989582dcd193c36b8c2eea4b99a1c1d404adfed6906ebb250a0b94',18164]]){
  const plan=contractRules.validateProjectPlan(JSON.parse(job.result.text));
  assert.deepEqual(plan,JSON.parse(job.result.text));assert.equal(contractRules.digest(plan),hash);assert.equal(contractRules.canonical(contractRules.specificationView(plan)).length,characters);
 }
});
test('the texts for the writer and the reviewer state what the checks demand',async()=>{
 const {firstScreenArea,MATRIX_PROFILES}=await import('../scripts/project-visual-check.mjs'),{PERCEPTION}=await import('../scripts/project-perception.mjs');
 const sideways=MATRIX_PROFILES.filter(p=>p.isMobile&&p.width>p.height).sort((a,b)=>a.height-b.height)[0],{width,height}=firstScreenArea('/any',sideways),side=PERCEPTION.targetSize.mobile;
 assert.ok(wordFormat.includes(`one cell needs ${side}x${side} px on a phone. A phone held sideways shows ${sideways.width}x${sideways.height} px, below Katie's header ${width}x${height} px; routes under /project-pilots/ need no sign-in, which the verifier never has, and have no header or sidebar.`));
 const shape=/^acceptance = (\{.*\})\.$/m.exec(wordFormat)[1],keys=value=>Object.keys(value).sort(),{acceptance}=currentGamePlan().game;
 for(const key of [...keys(acceptance),...keys(acceptance.opponent),...keys(acceptance.opponent.levels[1]),...keys(acceptance.positions[0]),...keys(acceptance.scenarios[1])])assert.match(shape,new RegExp('\\b'+key+'\\??:|\\b'+key+'\\b'),key);
 for(const text of ['schemaVersion:2','legalActions(state)','status(state)','chooseAction(state,level)','empty exactly when the game is over','goto path "<finalContract.path>?position=<id>"',
  'Chance comes only from a seed in the state: an outcome such as a throw is never a field of an action, never an entry of legalActions and never a side in toMove.','Register a finished game too.',
  'sound:true means the level takes an immediate win and prevents an immediate loss; false only for a level the brief wants weak or random, and for every level where the state holds something a level must not know (throws to come from a seed, hidden cards or ships).',
  'register a position in which the side to act can win at once and one in which it must prevent a loss, as far as the game has such states','only where the brief states them','the first two actions are random, the sides change, and a draw is no win','Where the brief gives no number, leave room for luck: at most 7 of 10 in a game that good play draws or that has chance, and no beats between two strong levels there.',
  'projectEvidence.priorProject.savedSpecification','firstscreen included'])assert.ok(wordFormat.includes(text),text);
 // Every number in the text is the bound of a validator: it is accepted, and the next one is refused.
 const told=pattern=>Number(pattern.exec(wordFormat)[1]),admitted=change=>{const plan=currentGamePlan();change(plan.game.acceptance);try{contractRules.validateProjectPlan(plan);return true;}catch{return false;}};
 const fill=(list,count,entry)=>{while(list.length<count)list.push(entry(list.length));list.length=count;};
 for(const [pattern,set] of [
  [/Positions \(1 to (\d+)\)/,(a,n)=>fill(a.positions,n,i=>({id:'late-'+i,state:{count:3}}))],
  [/levels: 1 to (\d+)\./,(a,n)=>fill(a.opponent.levels,n,i=>({id:'level-'+i,sound:false}))],
  [/at most (\d+) games in all/,(a,n)=>{a.opponent.levels[1].beats=['random',1,n];}],
  [/movems \(50 to (\d+) ms/,(a,n)=>{a.opponent.movems=n;}],
  [/positions and levels: at most (\d+) characters/,(a,n)=>{a.positions.push({id:'p'.repeat(n),state:{count:3}});}],
  [/positions and levels: at most (\d+) characters/,(a,n)=>{a.opponent.levels.push({id:'l'.repeat(n),sound:false});}],
 ]){const most=told(pattern);assert.equal(admitted(a=>set(a,most)),true,String(pattern));assert.equal(admitted(a=>set(a,most+1)),false,String(pattern));}
 assert.equal(admitted(a=>{a.opponent.movems=told(/movems \((\d+) to/);}),true);assert.equal(admitted(a=>{a.opponent.movems=told(/movems \((\d+) to/)-1;}),false);
 const elements=told(/names 1 to (\d+) elements/),listOf=n=>Array.from({length:n},(_,i)=>({selector:'#e'+i}));
 assert.deepEqual([elements,elements+1].map(n=>contractRules.browserContract.safeParse({...currentGamePlan().finalContract,firstscreen:listOf(n)}).success),[true,false]);
 // Both read the same format, and the reviewer also gets the questions that no program can answer.
 const h=harness(),compose=h.job('compose','compose');h.jobs.push(compose);await h.execute({mission:h.mission,job:compose},async()=>assert.fail('Saved'));
 compose.status='completed';compose.result=h.commits.at(-1).p_result;const review=h.job('review','review');h.jobs.push(review);let instruction;
 await h.execute({mission:h.mission,job:review},async(_,text)=>{instruction=text;return {text:JSON.stringify({verdict:'approve',findings:'Checked.',checks:h.ids.map(id=>({id,passed:true,evidence:'Checked.'}))}),model:'offline'};});
 assert.ok(instruction.includes(wordFormat));
 for(const question of [/Compare finalContract\.firstscreen and game\.acceptance\.opponent with the brief/,/every registered position is a state the game can be in, that a finished game is among them and that a browser scenario opens it/,/a route the brief names still leads to the page/,/No finding: sound:false for every level where the state holds something a level must not know/,/chance that comes only from a seed in the state/,/a beats that leaves room for luck/,/for a sound level that the positions hold one in which the side to act can win at once and one in which it must prevent a loss, as far as the game has such states/,/A candidate with acceptance schemaVersion 1 was admitted in the earlier format/])assert.match(instruction,question);
});
