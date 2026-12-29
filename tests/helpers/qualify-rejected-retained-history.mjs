// Nonbillable historical import in the existing disposable full-schema fixture.
// All identities, source and provider responses below are synthetic. Historical
// decisions are seeded as prior facts; the NEW offer/decision/dispatch and all
// lifecycle phases use the real runtime, never a substitute authorization.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,rmSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {accessibleNativeFixtureBaseline} from './native-accessible-fixture-baseline.mjs';
import {assertDirectProjectCommissioning} from './assert-direct-project-commissioning.mjs';
import {createLifecycleCheckpoint,archive} from './qualify-lifecycle-continuation.mjs';
import {qualifyResourceLifecycle} from './qualify-resource-lifecycle.mjs';
import {readRecoveryArtifact} from './native-recovery-artifacts.mjs';
import {createNativeWipCheckpointer} from '../../scripts/benchmark/native-wip-checkpoint.mjs';
import {encodeDeveloperHandoff} from '../../scripts/benchmark/developer-dispatch-contract.mjs';
import {projectMarker} from '../../scripts/project-context.mjs';
import {modules} from './load-project-modules.mjs';

export async function qualifyRejectedRetainedHistory(db,rival){
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
 const row=async(table,key,value)=>(await one('select to_jsonb(t) v from '+table+' t where '+key+'=$1',[value]))?.v;
 const load=modules(),{digest}=load('@/lib/projects/contract');
 const native=load('@/lib/agents/native-package-capacity-checkpoint');
 const migration=name=>readFileSync('supabase/migrations/'+name,'utf8');
 const install=async name=>{await db.query('reset role');await db.query(migration(name));await db.query('set role service_role');};
 // Use the actual commissioned hierarchy, SMART contracts and original
 // ordinary approval. Authorize an accessible exact-file fixture baseline.
 const baseline=accessibleNativeFixtureBaseline('0015bcdb8ac9ad94b7c74d1a4cd76737903b1319');
 const c=await assertDirectProjectCommissioning(db,rival,{baseline,actualClaims:true,retainedHistory:true,developmentTokens:150000,packageTokens:210000});
 const ids={authorityKind:'ordinary-developer',project:c.project,mission:c.mission,task:c.job.id,owner:c.owner,account:c.approval.account_id,scopeHash:c.scope};
 const {project,task,mission,owner,account}=ids;
 const fixture=await createLifecycleCheckpoint(db,ids,{initial:true});
 const {root,remote,context}=fixture, workspace=join(root,'source'),release='e'.repeat(40),signing='synthetic-only-rejected-retained-handoff-key';
 const contextWithScope={...context,scopeHash:ids.scopeHash};
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
 const write=(dir,name,value)=>writeFileSync(join(dir,name),typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value));
 const approvals=async()=>(await db.query('select to_jsonb(a) v from benchmark_native_spending_approvals a where task_id=$1 order by created_at,id',[task])).rows.map(r=>r.v);
 const calls=async()=>(await db.query('select to_jsonb(c) v from benchmark_budget_calls c where account_id=$1 order by created_at,id',[account])).rows.map(r=>r.v);
 const issue={number:829,user:{login:'mfackrell'},html_url:'https://github.com/mfackrell/katie/issues/829',body:''};
 const receiptFor=run=>({version:1,repository:'mfackrell/katie',issue_number:issue.number,run_id:run,outcome:'BLOCKED',pr_url:null,tested_head_sha:null,reviewed_head_sha:null,checks:{build:'failure',test:'false',review:'skipped',repair:'skipped',retest:'skipped',final_review:'skipped'}});
 const stamp=async()=>(await one('select clock_timestamp() t')).t.toISOString();
 const historyDir=run=>join(root,'retained-runs',String(run));
 const writeRun=({run,sha,start,end,diagnostics,sourceCalls,denial,deniedReservation})=>{
  const dir=historyDir(run);mkdirSync(dir,{recursive:true});
  const workflow={id:run,status:'completed',conclusion:'failure',event:'workflow_dispatch',path:'.github/workflows/autonomous-development.yml',head_branch:'main',head_sha:sha,run_attempt:1,repository:{full_name:'mfackrell/katie'},head_repository:{full_name:'mfackrell/katie'},created_at:start,updated_at:end,html_url:'https://github.com/mfackrell/katie/actions/runs/'+run};
  const jobId=run*100+5,build={id:jobId,name:'build',run_id:run,run_attempt:1,status:'completed',conclusion:'failure',started_at:start,completed_at:end};
  const bytes=archive(diagnostics);write(dir,'artifact.zip',bytes);
  write(dir,'workflow.json',workflow);write(dir,'artifacts.json',{total_count:1,artifacts:[{id:run*100+1,name:'native-execution-diagnostics',expired:false,size_in_bytes:bytes.length,workflow_run:{id:run,head_sha:sha}}]});
  write(dir,'jobs.json',{total_count:1,jobs:[build]});
  const reservations=sourceCalls.map(x=>Number(x.reserved_tokens));if(deniedReservation)reservations.push(deniedReservation);
  const log=reservations.map((n,i)=>end+' NATIVE_GATEWAY_INPUT_COUNT '+JSON.stringify({inputTokens:n-5120,opaqueHeadroom:0,outputCap:4096,protocolHeadroom:1024,reservationTokens:n,requestHash:digest({run,index:i,reservation:n})}));
  if(denial)log.push(end+' NATIVE_GATEWAY_DENIAL_CODE '+denial);
  write(dir,'job-'+jobId+'.log',log.join('\n'));
  // The current run is at the root; preserve only one copy in the transport
  // inventory until the next run replaces it. Earlier records stay immutable.
  for(const name of ['workflow.json','artifacts.json','artifact.zip','jobs.json','job-'+jobId+'.log'])cpSync(join(dir,name),join(root,name));
  rmSync(dir,{recursive:true,force:true});
  return {workflow,jobId,bytes};
 };
 const preserveCurrent=()=>{
  const w=JSON.parse(readFileSync(join(root,'workflow.json'),'utf8')),dir=historyDir(w.id);mkdirSync(dir,{recursive:true});
  for(const name of ['workflow.json','artifacts.json','artifact.zip','jobs.json','job-'+(w.id*100+5)+'.log'])cpSync(join(root,name),join(dir,name));
  // Do not read from the inventory while both copies exist.
 };
 const readGitCommit=async sha=>({sha:git(remote,'rev-parse',sha),tree:{sha:git(remote,'show','-s','--format=%T',sha)},parents:git(remote,'show','-s','--format=%P',sha).split(' ').map(sha=>({sha})),message:git(remote,'show','-s','--format=%B',sha)});
 const refs=async()=>git(remote,'for-each-ref','--format=%(refname) %(objectname)','refs/tags/katie-wip/'+task+'/').split('\n').filter(Boolean).map(line=>{const [ref,sha]=line.split(' ');return {ref,object:{sha}};});
 const snapshot=async()=>(await one('select benchmark_lifecycle_snapshot($1) v',[task])).v;
 const proofInput=async()=>({task:await row('agent_tasks','id',task),context:contextWithScope,snapshot:await snapshot(),handoffKey:signing,
  missionCalls:(await db.query('select to_jsonb(c) v from mission_calls c where job_id=$1 order by id',[task])).rows.map(r=>r.v),
  dispatchEvents:(await db.query("select to_jsonb(e) v from project_events e where project_id=$1 and event='developer_native_dispatch_claimed' order by id",[project])).rows.map(r=>r.v),
  github:async(path,binary)=>readRecoveryArtifact(root,path,binary),listWipRefs:refs,readIssue:async()=>issue,readCommit:readGitCommit,historicalApprovals:await approvals()});
 const startGrant=async(approvalId,sha,run)=>{
  assert.equal((await one('select developer_claim_dispatch($1,$2) v',[approvalId,sha])).v,true);
  const start=await stamp(),token=randomBytes(32).toString('hex');
  const g=(await one('select developer_issue_execution_grant($1,$2,$3,$4) v',[approvalId,task,token,sha])).v;
  issue.body='<!-- katie-managed-task:'+task+' -->\n\n'+projectMarker(context)+'\n'+encodeDeveloperHandoff({authorityKind:'ordinary-developer',taskId:task,projectId:project,accountId:account,approvalId,scopeHash:c.scope,contractHash:context.contractHash,baselineSha:baseline,releaseSha:sha,expiresAt:Date.parse(start)+3600000},signing,Date.parse(start));
  const sourceCalls=[];
  for(let i=0;i<3;i++){
   const call=(await one('select developer_native_reserve($1,$2,$3,$4,$5,$6) id',[token,project,g.executionEpoch,randomUUID(),'gpt-5.3-codex',8192])).id;
   const stored=await row('benchmark_budget_calls','id',call);
   await db.query('select benchmark_reconcile_provider_usage($1,$2,$3,true)',[stored.legacy_mission_call_id,'resp_fixture_'+call,{input_tokens:3072,output_tokens:2928,total_tokens:6000}]);
   sourceCalls.push(await row('benchmark_budget_calls','id',call));
  }
  return {approvalId,sha,run,start,token,g,sourceCalls};
 };
 const blockHistory=async(run)=>{
  const receipt=receiptFor(run),external=(await row('agent_tasks','id',task)).external;
  await db.query('reset role');
  await db.query("update agent_tasks set status='blocked',external=external||$2::jsonb where id=$1",[task,{issueNumber:829,receipt}]);
  await db.query("update mission_assignments set status='failed',lease=null,lease_until=null,result=$2 where id=$1",[task,{detail:'Synthetic historical native interruption',external:{...external,issueNumber:829,receipt}}]);
  await db.query("update agent_missions set status='blocked' where id=$1",[mission]);
  await db.query("update work_projects set status='blocked',active_mission_id=$2,lease=null,lease_until=null where id=$1",[project,mission]);
  await db.query('set role service_role');
 };
 // Seed only previous decisions in the disposable database. The FK, unique
 // lineage and deferred exact-decision constraint stay installed throughout.
 const seedApproval=async(parentId,checkpoint,sha,limits,{offerCheckpoint=checkpoint,plan=null,retainedEvidence=null}={})=>{
  const parent=await row('benchmark_native_spending_approvals','id',parentId),next=randomUUID(),snapshotHash=digest({fixture:task,parentId,checkpoint,limits});
  const proposal={version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',checkpointSha:checkpoint.checkpointSha??null,binding:{taskId:task,projectId:project},snapshotHash,proposed:limits,
   ...(plan?{evidence:[{source:'authenticated-retained-wip-capacity',packageId:c.pkg.id,sourceStateHash:retainedEvidence.capacitySourceStateHash,checkpoint:retainedEvidence,plan}]}:{})};
  const offerId=digest(proposal),authority={...parent.developer_authority,checkpoint,limits,releaseSha:sha,snapshotHash,...(retainedEvidence?{retainedCapacityEvidence:retainedEvidence,retainedCapacityAmendment:{version:'authenticated-retained-wip-capacity-v1',packageId:c.pkg.id,proposalId:offerId,capacitySourceStateHash:retainedEvidence.capacitySourceStateHash}}:{})};
  await db.query('reset role');await db.query('begin');
  try{
   await db.query("insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at) values($1,$2,$3,$4,$5,$5,$6,$7,clock_timestamp()+interval '30 minutes')",[offerId,owner,task,project,snapshotHash,{...proposal,id:offerId},offerCheckpoint]);
   await db.query("insert into benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,trial_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id) values($1,$2,$3,$4,null,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15)",[next,owner,parent.actor_id,parent.chat_id,account,parent.repository,parent.model,parent.protocol_digest,limits.cumulativeTokens,c.deadline,project,task,authority,parentId,offerId]);
   await db.query("insert into benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id) values($1,$2,'approved',$3)",[offerId,owner,next]);
   await db.query("update benchmark_execution_grants set stopped_at=coalesce(stopped_at,clock_timestamp()) where account_id=$1 and stopped_at is null",[account]);
   await db.query("update work_projects set status='running',active_mission_id=$2,lease=null,lease_until=null where id=$1",[project,mission]);
   await db.query("update agent_missions set status='running',deadline=$2 where id=$1",[mission,c.deadline]);
   await db.query("update mission_assignments set status='waiting_external',lease=null,lease_until=null,available_at=now() where id=$1",[task]);
   await db.query("update agent_tasks set status='dispatching',external=(external-'developerDispatchSince'-'developerReleaseSha')||jsonb_build_object('developerApprovalId',$2::uuid,'lifecycleProposalId',$3::text) where id=$1",[task,next,offerId]);
   await db.query("update project_work_packages set status='running' where id=$1",[c.pkg.id]);
   await db.query('commit');
  }catch(error){await db.query('rollback');throw error;}finally{await db.query('set role service_role');}
  return next;
 };
 try{
  // A real original grant and actual ledger settlements, followed by a clean
  // denial. No paid external provider or real credential is involved.
  const original=c.approval.id,originalLimits=(await row('benchmark_native_spending_approvals','id',original)).developer_authority.limits;
  const first=await startGrant(original,'a'.repeat(40),101);
  const denied=Number(originalLimits.developmentTokens)-Number(originalLimits.completionTokens)-18000+1;
  assert.ok(denied>=5120&&denied<=120000,'Synthetic initial denial must exceed only the existing native reserve');
  await assert.rejects(db.query('select developer_native_reserve($1,$2,$3,$4,$5,$6)',[first.token,project,first.g.executionEpoch,randomUUID(),'gpt-5.3-codex',denied]),/capacity|reserve|admission/i);
  writeRun({...first,end:await stamp(),diagnostics:{taskId:task,runId:'101',completed:false,phases:[{phase:'implementation'}],snapshots:[{label:'final',head:baseline,status:[]}]},denial:'GATEWAY_ADMISSION_DENIED',deniedReservation:denied});
  await blockHistory(101);
  const firstProof=(await native.authenticateNativePackageCleanBaseline({...await proofInput(),intent:'ordinary-package-capacity-correction'})).checkpoint;
  const historicalLimits={...originalLimits,cumulativeTokens:180000,developmentTokens:120000,developmentCalls:16,completionTokens:60000,completionCalls:4,assessmentTokens:60000,assessmentCalls:4,ceilingMicrousd:'2520000',durationSeconds:86400};
  const wipApproval=await seedApproval(original,firstProof,'b'.repeat(40),historicalLimits);
  const wipRun=await startGrant(wipApproval,'b'.repeat(40),102);
  const restoredPage='export default function Page(){return <div id="state">Retained implementation</div>}\n';
  mkdirSync(join(workspace,'app/pilot'),{recursive:true});writeFileSync(join(workspace,'app/pilot/page.tsx'),restoredPage);
  const request=join(root,'historical-request.md');writeFileSync(request,projectMarker(context));
  const raw=createNativeWipCheckpointer({workspace,tempRoot:root,toolsRoot:join(fixture.repo,'scripts'),requestFile:request,context,
   identity:{taskId:task,projectId:project,trialId:null,authorityKind:'ordinary-developer',approvalId:wipApproval,grantId:wipRun.g.grantId,executionEpoch:Number(wipRun.g.executionEpoch),runId:'102',runAttempt:'1',approvedScopeHash:c.scope},expectedHead:()=>baseline}).save({phase:'implementation',lastCompleted:{checkpointSha:baseline},boundary:true});
  const retainedWip={...raw,scopeHash:c.scope,releaseSha:wipRun.sha};
  preserveCurrent();writeRun({...wipRun,end:await stamp(),diagnostics:{taskId:task,runId:'102',completed:false,wipCheckpoint:raw,phases:[{phase:'implementation'}],snapshots:[{label:'final',head:baseline}]}});
  await blockHistory(102);
  const unused=await seedApproval(wipApproval,retainedWip,'c'.repeat(40),historicalLimits);
  const renewed=await seedApproval(unused,retainedWip,'c'.repeat(40),historicalLimits);
  const clean=await startGrant(renewed,'c'.repeat(40),103);
  // This 8192 reservation cannot fit 60k native after nine settled 6000-token calls.
  await assert.rejects(db.query('select developer_native_reserve($1,$2,$3,$4,$5,$6)',[clean.token,project,clean.g.executionEpoch,randomUUID(),'gpt-5.3-codex',8192]),/capacity|reserve|admission/i);
  preserveCurrent();writeRun({...clean,end:await stamp(),diagnostics:{taskId:task,runId:'103',completed:false,phases:[{phase:'implementation'}],snapshots:[{label:'final',head:baseline,status:[]}]},denial:'GATEWAY_ADMISSION_DENIED',deniedReservation:8192});
  await blockHistory(103);
  const preceding=await native.authenticateRetainedNativeCapacity({...await proofInput(),intent:'ordinary-retained-wip-capacity-correction'});
  // Preserve a genuine historical owner-level resource escalation in the
  // disposable fixture using the original Director's actual decision RPC.
  // This is prior synthetic history, NOT an added live management mission.
  await db.query('reset role');
  await db.query("update work_projects set status='running',active_mission_id=$2 where id=$1",[project,mission]);
  await db.query("update project_work_packages set status='review' where id=$1",[c.pkg.id]);
  await db.query('set role service_role');
  const escalationDetail='Historical native resource admission denial; owner resource decision is required before the retained task can finish.';
  const raiseTurn=await c.session({releaseProjectLease:true});
  assert.equal(raiseTurn.node.id,c.director.id);
  assert.equal((await c.decide(raiseTurn,[{action:'exception',reason:'resources',detail:escalationDetail}])).rows[0].project_org_decide,true);
  const raised=(await one('select to_jsonb(e) v from project_organization_exceptions e where project_id=$1 and detail=$2',[project,escalationDetail])).v;
  assert.equal(raised.status,'open');assert.equal(raised.owner_id,c.director.id);
  const escalationTurn=await c.session({releaseProjectLease:true});
  assert.equal(escalationTurn.node.id,c.director.id);
  assert.equal((await c.decide(escalationTurn,[{action:'escalate',exceptionId:raised.id}])).rows[0].project_org_decide,true);
  const ownerEscalation=await row('project_organization_exceptions','id',raised.id);
  assert.deepEqual(ownerEscalation,{...raised,status:'owner_required'});
  await blockHistory(103);
  const evidence={kind:preceding.kind,version:preceding.version,retainedWip:preceding.retainedWip,retainedDiagnosticsDigest:preceding.retainedDiagnosticsDigest,latestFailure:preceding.latestFailure,capacitySourceStateHash:digest({fixture:task,prior:'clean-capacity'})};
  // The previous synthetic consent must model the production bounded plan,
  // not merely the eight requests used by the deterministic provider fixture.
  // Native preflight requires 5/3/2/3 calls before the first new request.
  const priorPlan={implementation:5,initialReview:3,repair:2,finalReview:3,flexibleCalls:3,maxReservation:8192,plannedCalls:13,plannedTokens:13*8192,availableCalls:16,availableTokens:16*8192,contingencyTokens:3*8192};
  const previousCalls=await calls();
  assert.equal(previousCalls.length,9);
  const previousReserved=previousCalls.reduce((n,x)=>n+x.reserved_tokens,0);
  // The first denied request is outside this plan: use the authenticated
  // latest clean denial and actual settled reservation inventory.
  assert.equal(Math.max(...previousCalls.map(x=>x.reserved_tokens)),priorPlan.maxReservation);
  assert.equal(preceding.latestFailure.admission.reservationTokens,priorPlan.maxReservation);
  const priorDevelopmentTokens=previousReserved+priorPlan.availableTokens+historicalLimits.completionTokens;
  const priorCumulativeTokens=priorDevelopmentTokens+historicalLimits.assessmentTokens;
  const priorLimits={...historicalLimits,cumulativeTokens:priorCumulativeTokens,developmentTokens:priorDevelopmentTokens,developmentCalls:previousCalls.length+priorPlan.availableCalls+historicalLimits.completionCalls,ceilingMicrousd:String(priorCumulativeTokens*14)};
  assert.equal(priorLimits.developmentTokens-historicalLimits.completionTokens-previousReserved,priorPlan.availableTokens);
  assert.equal(priorLimits.developmentCalls-historicalLimits.completionCalls-previousCalls.length,priorPlan.availableCalls);
  const current=await seedApproval(renewed,retainedWip,'d'.repeat(40),priorLimits,{offerCheckpoint:evidence,retainedEvidence:evidence,plan:priorPlan});
  const rejected=await startGrant(current,'d'.repeat(40),104);
  // Reproduce the actual denied checkpoint against an out-of-scope tracked file.
  writeFileSync(join(workspace,'app/pilot/legacy.ts'),'export const unauthorized = true;\n');
  const dirty=createNativeWipCheckpointer({workspace,tempRoot:root,toolsRoot:join(fixture.repo,'scripts'),requestFile:request,context,
   identity:{taskId:task,projectId:project,trialId:null,authorityKind:'ordinary-developer',approvalId:current,grantId:rejected.g.grantId,executionEpoch:Number(rejected.g.executionEpoch),runId:'104',runAttempt:'1',approvedScopeHash:c.scope},expectedHead:()=>baseline});
  assert.throws(()=>dirty.save({phase:'implementation',lastCompleted:{checkpointSha:baseline},boundary:true}),/NATIVE_WIP_CHECKPOINT_DENIED/);
  const dirtyStatus=execFileSync('git',['status','--porcelain'],{cwd:workspace,encoding:'utf8'}).split('\n').filter(Boolean);
  assert.ok(dirtyStatus.some(x=>x.endsWith('app/pilot/legacy.ts')));
  preserveCurrent();writeRun({...rejected,end:await stamp(),diagnostics:{version:'bounded-execution-v1',taskId:task,runId:'104',completed:false,failure:'NATIVE_WIP_CHECKPOINT_DENIED',wipFailure:'NATIVE_WIP_CHECKPOINT_DENIED',lifecycleEvidence:null,recovery:{verification:'unverified',phase:'implementation',checkpointSha:raw.checkpointSha,completedCheckpointSha:baseline},phases:[{phase:'implementation',terminalEvent:'turn.failed',outcome:{code:1}}],snapshots:[{label:'final',head:baseline,status:dirtyStatus}]},denial:'NATIVE_WIP_CHECKPOINT_DENIED'});
  await blockHistory(104);
  // Restore the historical expired-window receipt and failed zero-call manager
  // through the existing full-schema scheduling/claim/commit path.
  await db.query('reset role');
  await db.query("update work_projects set status='running',active_mission_id=$2 where id=$1",[project,mission]);
  await db.query("update project_work_packages set status='review' where id=$1",[c.pkg.id]);
  const decision=(await one('select id from project_organization_decisions where project_id=$1 and assignment_id=$2',[project,c.pkg.commissioned_by])).id;
  await db.query("insert into project_execution_windows(id,project_id,owner_id,release_sha,decision_id,prior_cutoff,cutoff,prior_release_sha,authorized_at) values($1,$2,$3,$4,$5,$6::timestamptz-interval '1 day',$6,$7,$6::timestamptz-interval '1 day')",[current,project,owner,'d'.repeat(40),decision,c.deadline,'c'.repeat(40)]);
  await db.query('set role service_role');
  const scheduled=(await one('select project_org_schedule($1,$2) v',[project,await c.leaseProject()])).v;
  assert.ok(scheduled?.missionId,JSON.stringify(scheduled));
  const manager=(await one('select claim_mission_work() v')).v;assert.equal(manager.mission.id,scheduled.missionId);
  const detail='NATIVE_WIP_RECOVERY_DENIED: diagnostics do not identify unfinished same-task WIP';
  assert.equal((await one("select commit_mission_work($1,$2,$3,'[]','failed','blocked',null) v",[manager.job.id,manager.job.lease,{detail,diagnostic:{stage:'work',errorType:'Error',acceptedIssue:false}}])).v,true);
  await db.query("select finish_work_project($1,$2,'block',$3)",[project,await c.leaseProject(),{detail}]);
  await db.query('reset role');
  await db.query('update agent_missions set deadline=$2 where id in ($1,$3)',[mission,c.deadline,manager.mission.id]);
  // Install the exact production functions needed by the current retained
  // decision. The first floor patch is the deployed read-only capacity body;
  // unrelated historical management retries are not part of this fixture.
  // The frozen ordinary fixture predates the December 1 commitment
  // accounting helper required by the real retained capacity inspection.
  // Install its exact deployed definition and ACL, not a stub or a new
  // capacity formula. The final assessment commissions separate SMART
  // assignments after development has settled. The frozen November SMART
  // body charges cumulative contract ceilings against remaining tokens a
  // second time; the deployed body instead checks unspent commitments while
  // separately enforcing the cumulative delegated ceiling. Install the
  // complete canonical SMART body and its subsequent package-context patch.
  const commitments=migration('20261201153000_worker_commitment_accounting.sql');
  const commitmentStart=commitments.indexOf('CREATE OR REPLACE FUNCTION public.project_worker_unspent_commitments(');
  const commitmentEnd=commitments.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_contract(',commitmentStart);
  assert.ok(commitmentStart>=0&&commitmentEnd>commitmentStart,'Missing canonical worker commitment accounting');
  await db.query(commitments.slice(commitmentStart,commitmentEnd));
  assert.ok((await one("select to_regprocedure('public.project_worker_unspent_commitments(uuid,uuid,bigint)') v")).v);
  const smartSignature='public.project_smart_contract(uuid,uuid,uuid,text,jsonb,uuid,uuid,uuid)';
  const oldSmart=(await one('select pg_get_functiondef($1::regprocedure) v',[smartSignature])).v;
  assert.ok(oldSmart.includes('budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>project_org_remaining_tokens(w.id)'),'Expected historical double-counting SMART predecessor');
  const requestAdmission=migration('20261201174500_lifecycle_request_admission.sql');
  const smartStart=requestAdmission.indexOf('CREATE OR REPLACE FUNCTION public.project_smart_contract(');
  const smartEnd=requestAdmission.indexOf('CREATE OR REPLACE FUNCTION public.recover_mission_credit_failure(',smartStart);
  assert.ok(smartStart>=0&&smartEnd>smartStart,'Missing canonical SMART admission body');
  await db.query(requestAdmission.slice(smartStart,smartEnd));
  const packageContext=migration('20261203233000_retained_package_commissioning.sql');
  const contextNeedle="body:=pg_get_functiondef('"+smartSignature+"'::regprocedure);";
  const contextAnchor=packageContext.indexOf(contextNeedle);
  assert.equal(packageContext.split(contextNeedle).length,2,'Expected exactly one canonical SMART context patch');
  const contextStart=packageContext.lastIndexOf('DO $patch$',contextAnchor);
  const nextFunction=packageContext.indexOf(" body:=pg_get_functiondef('public.prepare_mission_development(uuid,uuid)'",contextAnchor);
  assert.ok(contextStart>=0&&contextAnchor>contextStart&&nextFunction>contextAnchor,'Missing deployed SMART context predecessor');
  // This DO block contains a second patch for a different native entrypoint.
  // Execute only the original SMART patch, with its exact anchor assertion.
  await db.query(packageContext.slice(contextStart,nextFunction)+'END $patch$;');
  const deployedSmart=(await one('select pg_get_functiondef($1::regprocedure) v',[smartSignature])).v;
  assert.ok(deployedSmart.includes('budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>w.token_limit'));
  assert.ok(deployedSmart.includes('project_worker_unspent_commitments(w.id,null,budget)>project_org_remaining_tokens(w.id)'));
  assert.ok(deployedSmart.includes('package.commissioned_by=p_job'));
  assert.ok(!deployedSmart.includes('budget+coalesce((select sum(token_limit) from project_worker_contracts where worker_id=w.id),0)>project_org_remaining_tokens(w.id)'));
  await db.query(migration('20261204003000_package_native_resource_amendment.sql'));
  const floor=migration('20261204013500_retained_native_resource_floor.sql');
  const floorStart=floor.indexOf('DO $patch$'),floorEnd=floor.indexOf('END $patch$;',floorStart)+'END $patch$;'.length;
  assert.ok(floorStart>=0&&floorEnd>floorStart);await db.query(floor.slice(floorStart,floorEnd));
  // Native host preflight uses the canonical locked delegated projection, not
  // the ordinary account-only snapshot. Install its deployed definition/ACL.
  await db.query(migration('20261206175600_delegated_native_forecast.sql'));
  for(const filename of ['20261207014500_retained_wip_capacity_inspection.sql','20261207032000_retained_wip_proposal_validation.sql','20261207051500_retained_wip_offer.sql','20261207070000_retained_wip_owner_decision.sql','20261208011500_retained_wip_nested_source.sql','20261208130000_retained_wip_rejected_inspection.sql'])await db.query(migration(filename));
  // Use the exact previous token guard patches, not a permissive test guard.
  for(const filename of ['20261202160500_worker_allocation_rebalance.sql','20261202170000_research_owner_resource_renewal.sql']){
   const sql=migration(filename),body=sql.indexOf("body:=pg_get_functiondef('public.project_org_identity_guard()'"),begin=sql.lastIndexOf('DO $patch$',body),end=sql.indexOf('END $patch$;',body)+'END $patch$;'.length;
   assert.ok(begin>=0&&body>begin&&end>body);await db.query(sql.slice(begin,end));
  }
  await db.query(migration('20261208143000_retained_owner_reentry.sql'));
  await db.query(migration('20261213220436_retained_inspection_planning.sql'));
  // The ordinary full-schema predecessor predates Mission104 and the
   // single-package assessed-closure migration. Install the exact canonical
   // predecessor DDL and functions for this ordinary route, not substitute
   // predicates or synthetic authorization receipts for the legacy route.
   const sliceSql=(sql,start,end)=>{
    const a=sql.indexOf(start),b=sql.indexOf(end,a+start.length);
    assert.ok(a>=0&&b>a,'Missing canonical migration section: '+start);
    return sql.slice(a,b);
   };
   const execution=migration('20261124233000_mission104_package_execution_authority.sql');
   const checkpointSql=migration('20261127165500_retained_native_checkpoint_continuation.sql');
   const paidSql=migration('20261125190000_package_completion_recovery.sql');
   const reviewedSql=migration('20261128193901_single_package_reviewed_completion.sql');
   const absent=async name=>!(await one('select to_regclass($1) v',['public.'+name])).v;
   if(await absent('project_package_execution_receipts')){
    await db.query(sliceSql(execution,'create table public.project_package_execution_receipts(','create function public.project_org_package_execution_fingerprint('));
    await db.query('revoke all on function public.project_org_package_execution_required(uuid) from public,anon,authenticated,service_role;grant execute on function public.project_org_package_execution_required(uuid) to service_role;');
   }
   if(await absent('project_package_paid_responses'))await db.query(sliceSql(paidSql,'create table public.project_package_paid_responses(','create table public.project_package_completion_receipts('));
   if(await absent('project_package_checkpoint_continuations'))await db.query(sliceSql(checkpointSql,'CREATE TABLE public.project_package_checkpoint_continuations (','CREATE FUNCTION public.project_org_package_checkpoint_terms()'));
   // Install the scheduler's actual historical package gate with the original
   // migration's exact source-anchor check. Ordinary projects have no such
   // receipt; the legacy branch is never authorized by this fixture.
   const schedulerPatch=sliceSql(execution,"('public.project_org_schedule(uuid,uuid)',","('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)',");
   const match=schedulerPatch.match(/\$before\$([\s\S]*?)\$before\$,\s*\$after\$([\s\S]*?)\$after\$/);
   assert.ok(match,'Missing exact historical scheduler patch');
   let scheduler=(await one("select pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure) v")).v;
   // The frozen ordinary hierarchy starts at the November 16 exception
   // wrapper. The Mission104 patch expects the lock introduced by the
   // November 24 commissioning capacity migration, not that older wrapper.
   // Install its exact preceding scheduler patch and immutable receipt DDL;
   // the ordinary project cannot enter the special commissioning branch.
   if(!scheduler.includes(match[1])&&!scheduler.includes(match[2])){
    const predecessor=migration('20261124173000_owner_coding_capacity_recovery.sql');
    if(await absent('project_coding_capacity_receipts'))await db.query(sliceSql(predecessor,'CREATE TABLE public.project_coding_capacity_receipts(','-- Bind owner consent'));
    assert.equal((await one('select count(*)::int n from project_coding_capacity_receipts')).n,0,'No special commissioning authority in ordinary fixture');
    const prior=sliceSql(predecessor,"b:=pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure);","b:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);");
    const priorMatch=prior.match(/\$old\$([\s\S]*?)\$old\$;\s*t:=\$new\$([\s\S]*?)\$new\$;/);
    assert.ok(priorMatch,'Missing canonical commissioning scheduler predecessor');
    // The frozen November 16 wrapper assigns the initial call to r, but
    // returns the recovery fallback directly. Only the initial assignment
    // matches the November 24 migration's exact replacement anchor.
    assert.equal(scheduler.split(priorMatch[1]).length,2,'Expected one original scheduler assignment');
    assert.equal(scheduler.split('return project_org_schedule_before_exception_recovery(p_project,p_lease);').length,2,'Expected distinct recovery fallback');
    // Preserve the canonical first-occurrence replacement and fallback.
    await db.query(scheduler.replace(priorMatch[1],priorMatch[2]));
    scheduler=(await one("select pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure) v")).v;
   }
   if(!scheduler.includes(match[2])){
    assert.equal(scheduler.split(match[1]).length,2,'Unexpected Mission104 scheduler predecessor');
    await db.query(sliceSql(checkpointSql,'CREATE OR REPLACE FUNCTION public.project_org_package_execution_schedule(','CREATE OR REPLACE FUNCTION public.project_org_package_corrective_gate_allowed('));
    await db.query(scheduler.replace(match[1],match[2]));
   }
   assert.equal((await one('select project_org_package_execution_required($1) v',[project])).v,false);
   assert.equal((await one('select count(*)::int n from project_package_checkpoint_continuations where project_id=$1',[project])).n,0);
   await db.query(sliceSql(reviewedSql,'CREATE OR REPLACE FUNCTION public.project_org_closure_guard()','CREATE OR REPLACE FUNCTION public.project_review_settlement_consumption_guard()'));
   await db.query(migration('20261128203500_direct_package_assessed_closure.sql'));
   // The frozen November scheduler also predates dependency-ready SMART
   // commissioning. Production does not create a management turn for an
   // unready downstream assignment or one with an existing admission.
   await db.query(migration('20261130141000_dependency_ready_smart_commissioning.sql'));
   assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='public.project_smart_pending(uuid)'::regprocedure")).hash,'c4c3bf82cb401690100d8d4909fe3534','Exact deployed dependency-ready SMART scheduler');
   assert.equal((await one("select md5(prosrc) hash from pg_proc where oid='public.project_org_direct_package_evidence(uuid)'::regprocedure")).hash,'f223b80458c550eaa3e54b19e15a2d48','Exact deployed direct-package evidence predicate');
  const followup=migration('20261129000000_project_followup_context.sql');
  if(!(await one("select to_regprocedure('public.project_followup_source(uuid)') v")).v){
   await db.query(followup.slice(followup.indexOf('create function public.project_followup_source(p_project uuid)'),followup.indexOf('create function public.create_project_followup('))+"revoke all on function public.project_followup_source(uuid) from public,anon,authenticated,service_role;grant execute on function public.project_followup_source(uuid) to service_role;");
  }
  // This schema predates the release phase: no project of it has a release authority.
  await db.query("create function public.project_release_authorized(p_project uuid) returns boolean language sql stable as $$select false$$;grant execute on function public.project_release_authorized(uuid) to service_role;");
  await db.query('set role service_role');await rival.query('set role service_role');
  assert.equal((await calls()).length,12);assert.equal((await approvals()).length,5);
  assert.equal((await row('work_projects','id',project)).status,'blocked');
  assert.equal((await row('work_projects','id',project)).active_mission_id,manager.mission.id);
  // No rejected dirty bytes survive. The real host will restore only the
  // earlier immutable WIP from the bare remote.
  rmSync(workspace,{recursive:true,force:true});
  const prepareCompletion=()=>preserveCurrent();
  await qualifyResourceLifecycle(db,rival,ids,{approval_id:current,release_sha:release},{retained:{fixture,issue,signing,release,managerJobId:manager.job.id,packageId:c.pkg.id,restoredPage,organization:c,prepareCompletion,ownerEscalation,escalationAssignment:escalationTurn.job}});
 }finally{rmSync(root,{recursive:true,force:true});}
}
