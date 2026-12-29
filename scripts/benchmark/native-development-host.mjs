import {pathToFileURL} from 'node:url';
import {task4aVerifierReader,validateTask4aVerifierCheckpoint} from './task4a-verifier-recovery.mjs';
import {task4aSuccessorRequestCap} from './task4a-successor-envelope.mjs';
import {loadTask4aLinkedDiagnostics} from './task4a-failed-run-link.mjs';
import {readDeveloperHandoff} from './developer-dispatch-contract.mjs';
import {readProviderExecutionHandoff} from './provider-execution-handoff.mjs';
import {PROVIDER_EXECUTION_MODEL,providerExecutionForwarder} from './provider-execution-native.mjs';
import {validateProviderFinalReviewHistory} from './provider-execution-recovery.mjs';
import {readOrdinaryNativeAuthority,readOrdinaryLifecycleCapacity,classifyTask4aRecoveryHistory} from './ordinary-native-authority.mjs';
import {readNativeLifecycleCapacity} from './native-capacity-forecast.mjs';
import {testChangesOf,approvedTestChanges} from './native-test-changes.mjs';
import {executeNativeDevelopmentLifecycle,nativeProgressIdentity,compactNativeLifecycle} from './native-development-lifecycle.mjs';
import {readNativeDeliveryPlan,createNativePhaseBudget,createNativeRunDeadline,nativeStop,nativeStopError,classifyNativeStop,creditStopDetail,nativeCapacityFunctionAbsent,NATIVE_RUN_POLICY} from './native-run-policy.mjs';
import {readVerificationResult,boundVerificationResult,verificationInconclusive,verificationStopSummary,verificationLogTail} from './native-verification-summary.mjs';
import {createTask4aFailedVerifierCapability,createTask4aVerificationFirstCapability,recoveryCompletedEvidence,recoveryRefs,recordedRefs,unrecordedRunStart,loadRecoveryDiagnostics,loadRetainedOrdinaryRecoveryDiagnostics,validateRecoveryRecords,prepareRecovery,continueEarlierAttempt,githubRecoveryReader} from './native-wip-recovery.mjs';
import {checkpointEvidenceStore} from './native-checkpoint-evidence.mjs';
import {restoreNativeVisualEvidence,stageNativeVisualRecovery} from './native-visual-recovery.mjs';
import {createNativeWipCheckpointer} from './native-wip-checkpoint.mjs';
import {sanitizeEvidence,worktreeEvidence,NATIVE_EXECUTION_EVIDENCE_VERSION} from './native-execution-evidence.mjs';
import {NATIVE_ADMISSION_DIAGNOSTICS_VERSION} from './native-request-admission.mjs';
import {nativeWorkerRequestView} from './native-worker-request.mjs';
import {preflightNativeChild} from './native-child-preflight.mjs';
import {openNativeProductionRuntime} from './native-runtime-capsule.mjs';
// Trusted GitHub Actions host. Never run this file from the candidate worktree.
// For paid execution it requires a separate, previously owner-approved spending
// record and an explicit privileged workflow switch; CI/synthetic jobs cannot pay.
import {existsSync,cpSync,readFileSync,writeFileSync,renameSync,mkdtempSync,mkdirSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createNativeHttpBridge,nativeChildInterruptionRetryable} from './native-http-bridge.mjs';
import {NATIVE_WORKER} from './shared-native-policy.mjs';
import {createResponsesProvider,patientFetch,NATIVE_INPUT_COUNT_VERSION} from './native-provider-receipts.mjs';
import {assertBenchmarkDollarCeiling,readVerifiedBenchmarkPricing} from './paid-dollar-ceiling.mjs';
import {tokenDigest} from './authenticated-native-gateway.mjs';
import {readNativeHandoff} from './native-dispatch-contract.mjs';
import {assertTrustedBoundary,protectedNativeMounts,protectedDelegatedSourceMounts,protectedGitConfig} from './native-trust-boundary.mjs';
import {sharedNativeContainerArgs} from './shared-native-container.mjs';
const require=createRequire(join(process.cwd(),'package.json'));
const {createClient}=require('@supabase/supabase-js');
const [,,requestFile,manifestFile,childFile]=process.argv;
const denied=message=>{throw Error('NATIVE_HOST_DENIED: '+message)};
const runStartedAt=Date.now();
if(!requestFile||!manifestFile||!childFile)denied('missing verified inputs');
const signingKey=process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY;
const requestBody=readFileSync(requestFile,'utf8');
const providerExecution=/<!--\s*katie-native-provider[:\s]/.test(requestBody);
const task4a=/<!--\s*katie-native-task4a[:\s]/.test(requestBody);
const ordinary=task4a||/<!--\s*katie-native-developer[:\s]/.test(requestBody);
const proof=(providerExecution?readProviderExecutionHandoff:ordinary?readDeveloperHandoff:readNativeHandoff)(requestBody,signingKey);
const manifest=JSON.parse(readFileSync(manifestFile,'utf8'));
for(const key of ['authorityKind','accountId','scopeHash','releaseSha','requestHash','taskId','trialId','approvalId','projectId','contractHash','benchmarkContractHash','baselineSha','expiresAt','continuationId','task4aContinuationId','startupRecoveryId','developmentRenewalId','pregrantRecoveryId','paidSuccessorId','resourceAmendmentId'])
 if(manifest[key]!==proof[key])denied('handoff changed after signature verification');
if(manifest.productionRuntime!==proof.productionRuntime||JSON.stringify(manifest.recovery)!==JSON.stringify(proof.recovery))denied('runtime handoff changed after verification');
if(process.env.GITHUB_REPOSITORY!=='mfackrell/katie')denied('repository identity mismatch');
const productionRuntime=proof.productionRuntime?openNativeProductionRuntime(proof.productionRuntime,proof,signingKey):null;
// Production capsules are emitted only by the enabled server dispatcher after
// its task-specific owner approval. Legacy staging retains its separate switch.
if((ordinary||providerExecution)&&!productionRuntime)denied('execution requires authenticated production runtime');
if(providerExecution&&(proof.releaseSha!==process.env.GITHUB_SHA||process.env.GITHUB_REF!=='refs/heads/main'))denied('provider execution release mismatch');
if(!productionRuntime&&process.env.KATIE_BENCHMARK_PAID_EXECUTION!=='enabled')
 denied('no separately enabled paid benchmark run');
const url=productionRuntime?.url??process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey=productionRuntime?.serviceRoleKey??process.env.KATIE_BENCHMARK_SERVICE_ROLE_KEY;
if(productionRuntime)process.stdout.write('::add-mask::'+serviceKey+'\n');
const providerKey=process.env.OPENAI_API_KEY;
if(!url||!serviceKey||!providerKey||!process.env.GITHUB_RUN_ID)
 denied('gateway credentials unavailable');
if(!productionRuntime&&url!=='https://iytvavgbaainnsrecmcx.supabase.co')
 denied('benchmark execution is restricted to the authorized staging Supabase project');
const db=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
const readOne=async(table,column,value,fields='*')=>{
 const {data,error}=await db.from(table).select(fields).eq(column,value).maybeSingle();
 if(error||!data)denied('required durable '+table+' record missing');
 return data;
};
const approval=providerExecution?null:await readOne('benchmark_native_spending_approvals','id',proof.approvalId);
if(!providerExecution&&(approval.trial_id!==(ordinary?null:proof.trialId)||approval.task_id!==proof.taskId||
 approval.project_id!==proof.projectId||approval.repository!==process.env.GITHUB_REPOSITORY||
 approval.revoked_at||((proof.startupRecoveryId||proof.paidSuccessorId)?!approval.consumed_at:Boolean(approval.consumed_at))||new Date(approval.deadline).getTime()<=Date.now()))
 denied('owner spending approval is missing or consumed');
const trial=ordinary||providerExecution?null:await readOne('benchmark_three_arm_trials','id',proof.trialId);
const project=await readOne('work_projects','id',proof.projectId);
const account=providerExecution?null:await readOne('benchmark_budget_accounts','id',approval.account_id);
if((approval?.continuation_id??undefined)!==proof.continuationId)denied('continuation identity differs from owner approval');
let continuation=null;
if(proof.continuationId){
 if(!productionRuntime)denied('continuation requires production runtime');
 const live=await db.rpc('benchmark_continuation_live',{p_id:proof.continuationId,p_account:account.id,p_project:project.id});
 if(live.error||live.data!==true)denied('continuation authority is not live');
 const active=await db.rpc('benchmark_active_full_continuation',{p_project:project.id});
 continuation=active.data;
 if(active.error||!continuation||continuation.id!==proof.continuationId||continuation.owner_id!==approval.owner_id||continuation.trial_id!==trial.id||continuation.account_id!==account.id||new Date(approval.deadline)>new Date(continuation.deadline))denied('continuation owner or deadline mismatch');
}

if(productionRuntime&&!ordinary&&!providerExecution){
 const qualification=await readOne('benchmark_production_qualifications','experiment_id',account.experiment_id);
 if(qualification.issue!==715||qualification.revoked_at||qualification.owner_id!==approval.owner_id||
  qualification.actor_id!==approval.actor_id||trial.experiment_id!==qualification.experiment_id||
  (!continuation&&(new Date(qualification.deadline).getTime()<=Date.now()||
  new Date(approval.deadline).getTime()>new Date(qualification.deadline).getTime())))
  denied('production qualification does not authorize this task and deadline');
}
const task=await readOne('agent_tasks','id',proof.taskId);
// A dispatch records the event that starts its run before it is sent. A run that another event started, for example an
// issue event that GitHub delivered an hour late, read the handoff of a dispatch it does not belong to: it never takes
// the grant from the run the task waits for.
if(ordinary&&task.external?.developerDispatchEvent==='workflow_dispatch'&&task.external?.developerApprovalId===proof.approvalId&&
 process.env.GITHUB_EVENT_NAME!=='workflow_dispatch')denied('this run was not started by the dispatch it read');
if(proof.startupRecoveryId){
 if(!productionRuntime)denied('startup recovery requires production runtime');
 const recovery=await readOne('benchmark_startup_recoveries','id',proof.startupRecoveryId);
 if(recovery.approval_id!==proof.approvalId||recovery.task_id!==proof.taskId||
    !/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA??'')||recovery.release_sha!==process.env.GITHUB_SHA||
    task.external?.startupRecoveryId!==proof.startupRecoveryId)
  denied('startup recovery task, approval or release mismatch');
}

const ordinaryAuthority=ordinary?await readOrdinaryNativeAuthority({db,proof,approval,project,account,task,releaseSha:process.env.GITHUB_SHA}):null;
const dispatch=ordinary||providerExecution?null:await readOne('benchmark_development_dispatches','task_id',proof.taskId,
 'task_id,trial_id,contract_hash,benchmark_contract_hash,baseline_sha,status');
// A token-only cap cannot discharge the owner's $10 per-arm approval.
// Verify model pricing AND the independent owner-controlled upper price ceiling
// before issuing any execution grant or allowing any paid provider traffic.
const pricing=providerExecution?null:await readVerifiedBenchmarkPricing(signal=>db.from('model_registry')
 .select('pricing_input_per_1m,pricing_output_per_1m,pricing_status')
 .eq('provider_name','openai').eq('model_id',approval.model).abortSignal(signal).maybeSingle());
if([5,6,7].includes(continuation?.plan?.version)){
 const cumulativeCap=continuation.plan.version===7?continuation.plan.cumulativeTokenCap:continuation.plan.version===6?625000:550000;
 const control=await db.rpc('benchmark_full_monetary_control',{p_account:account.id,p_continuation:continuation.id});
 if(control.error||control.data?.version!=='atomic-exposure-v1'||control.data.cumulativeTokenCap!==cumulativeCap||String(control.data.dollarCeilingMicrousd)!==String(continuation.plan.version===7?continuation.plan.dollarCeilingMicrousd:10000000)||Number(approval.max_tokens)!==cumulativeCap)denied('atomic cumulative monetary control unavailable');
}else if(!ordinary&&!providerExecution)assertBenchmarkDollarCeiling({
 armUsdCents:productionRuntime?1000:Number(process.env.KATIE_BENCHMARK_APPROVED_ARM_USD_CENTS),
 priceCeilingMicrosPerMillion:productionRuntime?28000000:Number(process.env.KATIE_BENCHMARK_APPROVED_MAX_USD_MICROS_PER_MILLION),
 publishedInputUsdPerMillion:pricing.pricing_input_per_1m,
 publishedOutputUsdPerMillion:pricing.pricing_output_per_1m,
 accountTokens:Number(account.cap_tokens),approvalTokens:Number(approval.max_tokens)
});
let delegatedTask=false;
if(!providerExecution&&(task.actor_id!==approval.actor_id||task.chat_id!==approval.chat_id)){
 const {data,error}=await db.rpc('benchmark_full_task_provenance',{p_task:task.id,p_project:project.id});
 delegatedTask=!error&&data===true;
}
if(!ordinary&&!providerExecution&&(trial.arm!=='full'||(!continuation&&trial.state!=='qualified')||
 trial.contract_sha256!==proof.benchmarkContractHash||trial.baseline_sha!==proof.baselineSha||
 dispatch.trial_id!==proof.trialId||dispatch.contract_hash!==proof.contractHash||
 dispatch.benchmark_contract_hash!==proof.benchmarkContractHash||dispatch.baseline_sha!==proof.baselineSha||dispatch.status!=='qualified'||
 approval.model!=='gpt-5.3-codex'||Number(account.cap_tokens)!==350000||
 trial.owner_actor_id!==approval.actor_id||
 account.trial_id!==trial.id||account.owner_actor_id!==approval.actor_id||
 project.actor_id!==approval.actor_id||project.chat_id!==approval.chat_id||
 project.status!=='running'||project.phase!=='development'||
 project.approved_hash!==project.approval_hash||!project.approved_hash||
 project.deadline<=new Date().toISOString()||
 ((task.actor_id!==approval.actor_id||task.chat_id!==approval.chat_id)&&!delegatedTask)))
 denied('trial, project, owner or task state mismatch');
// Complete local checkpoint setup before consuming owner execution authority.
const boundary=assertTrustedBoundary(process.cwd());
const checkpointBranch=process.env.KATIE_NATIVE_CHECKPOINT_BRANCH;
if(!/^agent\/issue-[0-9]+-[0-9]+-[0-9]+$/.test(checkpointBranch||'')||!process.env.GH_TOKEN)
 denied('durable Git checkpoint authority unavailable');
if(!process.env.HOME)denied('trusted host HOME unavailable');
execFileSync('gh',['auth','setup-git'],{env:{PATH:process.env.PATH||'',HOME:process.env.HOME,GH_TOKEN:process.env.GH_TOKEN},timeout:20000});
preflightNativeChild(boundary,childFile);
if(proof.developmentRenewalId){
 if(!productionRuntime||proof.startupRecoveryId)denied('invalid development renewal transport');
 const renewal=await readOne('benchmark_development_renewals','id',proof.developmentRenewalId);
 if(renewal.approval_id!==proof.approvalId||renewal.task_id!==proof.taskId||renewal.continuation_id!==proof.continuationId||task.external?.developmentRenewalId!==renewal.id)denied('development renewal identity mismatch');
}
if(proof.pregrantRecoveryId){
 if(!productionRuntime||!proof.developmentRenewalId||proof.startupRecoveryId)denied('invalid pregrant recovery transport');
 const recovery=await readOne('benchmark_development_pregrant_recoveries','id',proof.pregrantRecoveryId);
 if(recovery.renewal_id!==proof.developmentRenewalId||recovery.release_sha!==process.env.GITHUB_SHA||task.external?.pregrantRecoveryId!==recovery.id)denied('pregrant recovery identity or release mismatch');
}
let ownerApprovedSuccessor=Boolean(ordinary&&approval.previous_developer_approval_id)||continuation?.plan?.capacityRenewal===true||continuation?.plan?.version===7;
if(proof.paidSuccessorId){
 if(!productionRuntime||!proof.developmentRenewalId||proof.startupRecoveryId||proof.pregrantRecoveryId||process.env.KATIE_BENCHMARK_GATEWAY_DIAGNOSTICS!=='enabled'||NATIVE_ADMISSION_DIAGNOSTICS_VERSION!=='bounded-schema-v1')denied('instrumented paid successor transport required');
 const successor=await readOne('benchmark_development_paid_successors','id',proof.paidSuccessorId);
 const consent=await db.from('benchmark_amendment_successor_consents').select('id').eq('renewal_id',proof.developmentRenewalId).maybeSingle();
 if(consent.error)denied('successor consent inspection unavailable');
 ownerApprovedSuccessor=Boolean(consent.data);
 if(successor.renewal_id!==proof.developmentRenewalId||successor.release_sha!==process.env.GITHUB_SHA||successor.diagnostic_version!==NATIVE_ADMISSION_DIAGNOSTICS_VERSION||task.external?.paidSuccessorId!==successor.id)denied('paid successor identity or release mismatch');
}
if(proof.resourceAmendmentId){
 if(!productionRuntime||!proof.developmentRenewalId||proof.startupRecoveryId||proof.pregrantRecoveryId||proof.paidSuccessorId)denied('invalid resource amendment transport');
 const amendment=await readOne('benchmark_development_resource_amendments','id',proof.resourceAmendmentId);
 if(amendment.renewal_id!==proof.developmentRenewalId||amendment.approval_id!==proof.approvalId||amendment.task_id!==proof.taskId||amendment.continuation_id!==proof.continuationId||amendment.release_sha!==process.env.GITHUB_SHA||amendment.runtime_version!==NATIVE_INPUT_COUNT_VERSION||task.external?.resourceAmendmentId!==amendment.id)denied('resource amendment identity or release mismatch');
}
// Inspect recovery before consuming a fresh owner grant. The service-owned
// failed-run receipt and its immutable diagnostics authenticate the Git object.
const wipContext=JSON.parse(execFileSync(process.execPath,[join(process.env.RUNNER_TEMP,'project-tools','project-context.mjs'),'prepare',requestFile],{encoding:'utf8',timeout:20000}));
if(Boolean(wipContext?.providerExecution)!==providerExecution||providerExecution&&(project.organization_version!==1||project.approved_hash!==proof.scopeHash||wipContext.codingModel!==PROVIDER_EXECUTION_MODEL||wipContext.reviewModel!==PROVIDER_EXECUTION_MODEL))
 denied('provider execution project context mismatch');
if(project.organization_version===1){
 const assigned=await readOne('mission_assignments','id',task.id);
 const run=await readOne('project_runs','mission_id',assigned.mission_id);
 for(const key of ['projectId','baseSha','baselineSha','allowedPaths','cumulativePaths','contractHash'])
  if(JSON.stringify(wipContext[key])!==JSON.stringify(run.binding?.[key]))denied('director package dispatch context mismatch');
}
// Decode transport and reference exact duplicates only for ordinary packages.
// Every verifier and checkpoint continues to receive the original signed file.
const constrainedOrdinary=ordinary&&!task4a&&(project.organization_version===1||wipContext.allowedPaths.some(p=>!p.endsWith('/')));
const workerRequestView=constrainedOrdinary?nativeWorkerRequestView(requestBody,wipContext):null;
// The database knows which granted runs of this task left no record that can be read. Tags of such a run prove nothing
// and are left out. A database from before this fact answers with an absent function, and then every tag counts.
const granted=ordinary?await db.rpc('developer_run_position',{p_task:task.id}):{data:null};
if(granted.error&&!nativeCapacityFunctionAbsent(granted.error))denied('granted runs of the task unavailable');
const grantedRuns=granted.error?null:granted.data;
const pushedRefs=recoveryRefs(boundary.root,task.id),priorRefs=grantedRuns?recordedRefs(pushedRefs,task.id,grantedRuns):pushedRefs;
let recoveryPlan=null,priorCapacityObservations=[],priorRepairIterations=[],priorLifecycleEvidence=null,priorVisualRecovery=null;
// Only this exact owner-confirmed, pre-provider native-gate failure can start
// from its unchanged baseline without a native WIP checkpoint. It had no
// provider call or native source change; all ordinary failed tasks still
// require the existing authenticated diagnostics and checkpoint recovery.
const task4aHistory=providerExecution?{postpaid:false,pregrant:false}:classifyTask4aRecoveryHistory({proof,approval});
let task4aPregrant=false;
if(task4aHistory.postpaid&&priorRefs.length===0)
 denied('Post-paid Task 4A requires the existing authenticated WIP checkpoint');
if(task4aHistory.pregrant){
 if(priorRefs.length)denied('Task 4A pregrant recovery unexpectedly contains native WIP');
 const {data,error}=await db.rpc('task4a_pregrant_redispatch_ready',{
  p_task:task.id,p_approval:approval.id
 });
 if(error||data!==true||wipContext.baseSha!==wipContext.baselineSha)
  denied('Task 4A zero-inference original-task recovery evidence changed');
 task4aPregrant=true;
}

// A run of a plan decided from the first-run baseline starts fresh from that commit: the database attests that
// no granted run of the task left a record, whatever its earlier dispatch attempts left behind, the attested commit is
// the one this run starts from, and no run of the task left a checkpoint. A phase of it that is interrupted is not
// started a second time inside the run: like every run of a plan it stops, keeps its position and continues in the
// plan's next dispatch, in a round of its own.
let firstRunStart=false;
if(ordinary&&approval.developer_authority?.checkpoint?.kind==='first-run-baseline'){
 const baseline=approval.developer_authority.checkpoint;
 const attested=await db.rpc('developer_first_run_baseline',{p_task:task.id});
 // A database from before the first-run baseline: the run keeps exactly the rules it had.
 if(!(attested.error&&nativeCapacityFunctionAbsent(attested.error))){
  const current=attested.error?null:attested.data;
  if(!current||typeof current!=='object'||Object.keys(current).length!==Object.keys(baseline).length||
     Object.keys(baseline).some(field=>current[field]!==baseline[field])||
     baseline.checkpointSha!==wipContext.baseSha||priorRefs.length)
   denied('first-run baseline is not attested for this approval');
  firstRunStart=true;
 }
}
// The existing signed startup recovery proves zero historical mission calls, and the attested first-run
// baseline proves that no granted run left a record. Other failed tasks require positive evidence even when their
// Git refs vanished.
if(!providerExecution&&(priorRefs.length||(task.external?.receipt?.outcome==='BLOCKED'&&!proof.startupRecoveryId&&!task4aPregrant&&!firstRunStart))){
 let linkedEvidence=null;
 if(task.external?.task4aCapacityConsentDigest){
  const ready=await db.rpc('task4a_capacity_execution_ready',{p_approval:approval.id,p_release:process.env.GITHUB_SHA});
  if(ready.error||ready.data!==true)denied('Fresh capacity-successor execution claim required');
  // Recover the latest paid run normally, never the older failed-host bridge.
 }else if(task.external?.task4aReplacementClaimId){
  if(!task4aHistory.postpaid)denied('Replacement is only valid for original post-paid Task 4A');
  const ready=await db.rpc('task4a_replacement_authentic',{p_release:process.env.GITHUB_SHA});
  if(ready.error||ready.data!==true)denied('Exact replacement owner claim required');
  const receipt=await readOne('project_events','id',task.external.task4aReplacementAuthorizationId);
  if(receipt.event!=='task4a_replacement_authorized'||receipt.project_id!==project.id)
   denied('Replacement provenance unavailable');
  linkedEvidence=receipt.data?.proposal?.evidence;
 }
 const rawHistoricalReader=githubRecoveryReader(process.env.GITHUB_REPOSITORY);
 const historicalReader=approval.developer_authority?.task4aVerifierRecovery?await task4aVerifierReader(rawHistoricalReader):rawHistoricalReader;
 const retainedCapacity=approval.developer_authority?.retainedCapacityAmendment?.version==='authenticated-retained-wip-capacity-v1';
 let transport;
 if(retainedCapacity&&task.external?.pregrantTransportRun!==undefined){
  const receipt=await db.rpc('developer_pregrant_evidence',{p_approval:approval.id,p_target:proof.releaseSha});
  if(receipt.error||!receipt.data?.claimed||process.env.GITHUB_REF!=='refs/heads/main'||
     process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_RUN_ATTEMPT!=='1')
   denied('pregrant transport was not claimed for this release');
  transport=receipt.data;
 }
 // When the latest granted run left no usable record, this run continues from the checkpoint that run started from. The
 // record of that checkpoint is loaded in place of the missing one, and it must be the checkpoint of this approval.
 const ordinaryRuns=retainedCapacity||linkedEvidence?null:grantedRuns,unrecorded=ordinaryRuns?unrecordedRunStart(task,ordinaryRuns):null;
 const {record,diagnostics:priorDiagnostics,run:workflowRun}=retainedCapacity
  ?await loadRetainedOrdinaryRecoveryDiagnostics({task,repository:process.env.GITHUB_REPOSITORY,github:historicalReader,approval,project,context:wipContext,refs:priorRefs,proof,snapshot:ordinaryAuthority,readOne,transport})
  :linkedEvidence
   ?await loadTask4aLinkedDiagnostics({task,evidence:linkedEvidence,github:historicalReader})
   :await loadRecoveryDiagnostics({task:unrecorded?.task??task,repository:process.env.GITHUB_REPOSITORY,github:historicalReader,evidence:grantedRuns?checkpointEvidenceStore(db):null,emptyBaselineSha:!priorRefs.length&&wipContext.baseSha===wipContext.baselineSha?wipContext.baselineSha:null});
 if(unrecorded&&[record?.checkpointSha,approval.developer_authority?.checkpoint?.checkpointSha].some(sha=>sha!==unrecorded.start.checkpointSha))
  denied('the checkpoint before the run without a record differs from its evidence');
 // Authenticated diagnostics may carry measured history even when the accepted
 // predecessor stopped at the clean baseline and has no source to restore.
 // Capacity adapters still validate every observation against settled receipts.
 priorCapacityObservations=Array.isArray(priorDiagnostics?.capacityObservations)?priorDiagnostics.capacityObservations.slice(-64):[];
 priorLifecycleEvidence=priorDiagnostics?.lifecycleEvidence??null;
 priorRepairIterations=Array.isArray(priorDiagnostics?.repairIterations)?priorDiagnostics.repairIterations.slice(-64):[];
 if(approval.developer_authority?.task4aVerifierRecovery)validateTask4aVerifierCheckpoint(record,priorDiagnostics);
 if(record){
 priorVisualRecovery={record,run:workflowRun,repository:process.env.GITHUB_REPOSITORY,github:historicalReader};
 const completedEvidence=recoveryCompletedEvidence(record,priorDiagnostics);
 await validateRecoveryRecords({completedEvidence,record,task,context:wipContext,project,trialId:ordinary?null:proof.trialId,authorityKind:ordinary?'ordinary-developer':undefined,accountId:account.id,readOne});
 recoveryPlan=prepareRecovery({completedEvidence,workspace:boundary.root,tempRoot:process.env.RUNNER_TEMP,toolsRoot:join(process.env.RUNNER_TEMP,'project-tools'),requestFile,context:wipContext,record,
  refs:ordinaryRuns?recordedRefs(priorRefs,task.id,ordinaryRuns,{record,diagnostics:priorDiagnostics}):priorRefs});
 }
}
if(providerExecution&&proof.recovery){
 const authority=await readOne('project_package_checkpoint_continuations','authorization_id',proof.recovery.authorizationId);
 const live=await db.rpc('project_org_package_checkpoint_dispatch_live',{p_task:task.id,p_authorization:proof.recovery.authorizationId,p_release:proof.releaseSha});
 if(live.error||live.data!==true||authority.project_id!==project.id||authority.assignment_id!==task.id||authority.release_sha!==proof.releaseSha||
    !authority.proof||Object.keys(authority.proof).length!==Object.keys(proof.recovery).length||Object.keys(proof.recovery).some(k=>authority.proof[k]!==proof.recovery[k]))
  denied('authenticated final-review continuation unavailable');
 if(!priorRefs.length)denied('retained native provider checkpoint missing');
 const {record,diagnostics:priorDiagnostics,run:workflowRun}=await loadRecoveryDiagnostics({task,repository:process.env.GITHUB_REPOSITORY,github:githubRecoveryReader(process.env.GITHUB_REPOSITORY)});
 if(!record)denied('retained final-review checkpoint missing');
 priorVisualRecovery={record,run:workflowRun,repository:process.env.GITHUB_REPOSITORY,github:githubRecoveryReader(process.env.GITHUB_REPOSITORY)};
 const assigned=await readOne('mission_assignments','id',task.id);
 const run=await readOne('project_runs','mission_id',assigned.mission_id);
 const dispatch=await readOne('project_provider_dispatches','task_id',task.id);
 const {data:requests,error}=await db.from('project_provider_requests').select('*').eq('assignment_id',task.id).order('started_at');
 if(error||!requests)denied('settled historical requests unavailable');
 const completedEvidence=recoveryCompletedEvidence(record,priorDiagnostics);
 validateProviderFinalReviewHistory({record,diagnostics:priorDiagnostics,completedEvidence,task,project,context:wipContext,assignment:assigned,run,dispatch,requests,proof:proof.recovery});
 recoveryPlan=prepareRecovery({completedEvidence,workspace:boundary.root,tempRoot:process.env.RUNNER_TEMP,toolsRoot:join(process.env.RUNNER_TEMP,'project-tools'),requestFile,context:wipContext,record,refs:priorRefs});
 priorLifecycleEvidence=priorDiagnostics.lifecycleEvidence;
}else if(providerExecution&&(priorRefs.length||task.external?.receipt))denied('provider execution does not replay a previous run');
// Source restoration is nonbillable and must succeed before consuming consent.
const recovery=recoveryPlan?.restore()??null;
const delegatedSourceMounts=constrainedOrdinary?protectedDelegatedSourceMounts(boundary,wipContext):[];
// Restore original pixels before consuming fresh consent or dispatching a review.
// A completed review needs no new image transport or model request.
const visualAction=recovery?.lastCompleted?.adaptiveRepair?.nextAction??recovery?.phase;
const restoredVerification=recovery?.lastCompleted?.verification;
const previousVisualReview=visualAction==='verification'&&restoredVerification?.pending&&recovery?.lastCompleted?.review?.reviewedHeadSha!==restoredVerification.head?recovery?.lastCompleted?.review:undefined;
let restoredVisualEvidence=null;
if(['review','final-review','repair','verification'].includes(visualAction)&&
   (visualAction!=='verification'&&restoredVerification?.visualEvidence||previousVisualReview?.visualEvidence)){
 if(!priorVisualRecovery?.run)denied('authenticated screenshot workflow unavailable');
 try{restoredVisualEvidence=await restoreNativeVisualEvidence({...priorVisualRecovery,verification:restoredVerification,previousReview:previousVisualReview,temporaryRoot:process.env.RUNNER_TEMP});}
 catch(error){
  // A killed host never uploaded its pictures, and every picture expires. A run of a delivery plan verifies the restored
  // candidate again before anything paid, and that takes new pictures. Only the comparison with an earlier candidate is lost.
  if(!ordinary||task4a||approval.developer_authority?.delivery==null)throw error;
  console.log('NATIVE_SCREENSHOTS_NOT_RESTORED='+JSON.stringify({reason:sanitizeEvidence(error.message,[],200)}));
 }
}
const verificationFirstCapability=approval?.developer_authority?.task4aVerifierRecovery?createTask4aFailedVerifierCapability(recoveryPlan?.record,recovery):createTask4aVerificationFirstCapability(recoveryPlan?.record,recovery);
if(approval?.developer_authority?.task4aFinalSuccessor&&!verificationFirstCapability)denied('Final successor requires exact verification-first restoration');
let capacityRecovery=recovery;
// Advisory only. Recovery authentication above, grants/admission below remain
// authoritative. Forecast errors never call denied() or change phase selection.
const capacityObservations=[...priorCapacityObservations];
let latestCapacityForecast,forecastGrantId=null;
const capacityCompletedStages=new Set(recovery?.phase==='repair'?['implementation','initial_review']:verificationFirstCapability?['implementation']:[]),capacityNotRequiredStages=new Set();
const forecastCapacity=async phase=>{
 if(providerExecution)return;
 try{latestCapacityForecast=await (ordinary?readOrdinaryLifecycleCapacity:readNativeLifecycleCapacity)({db,task,project,approval,continuation,context:wipContext,recovery:capacityRecovery,phase,grantId:forecastGrantId,completedStages:[...capacityCompletedStages],notRequiredStages:[...capacityNotRequiredStages],observations:capacityObservations});}
 catch{latestCapacityForecast={version:'lifecycle-capacity-v1',kind:'forecast_not_authorization',status:'indeterminate',uncertainties:['forecast_unavailable']};}
 console.log('NATIVE_LIFECYCLE_CAPACITY='+JSON.stringify({status:latestCapacityForecast.status,shortages:latestCapacityForecast.shortages??[],phase:latestCapacityForecast.currentPhase??null}));
};
const recoveredAction=recovery?.lastCompleted?.adaptiveRepair?.nextAction;
await forecastCapacity(verificationFirstCapability?'verification':recoveredAction==='complete'?'do_completion':recoveredAction??recovery?.phase??'implementation');

const grantToken=randomBytes(48).toString('base64url');
// Authoritative capacity gate (SQL). Before any grant or paid work the database must
// guarantee the whole approved plan; otherwise the run stops with nothing consumed and
// the checkpoint untouched. A failing RPC fails closed. In every database that has the
// capacity function an approval without an enforceable delivery plan never starts a run
// (the dispatch claim refuses it as well). Only a database from before delivery plans,
// which has neither the function nor plans, keeps the earlier forecast rules
// (`forecastRules`): its runs pause at a forecast shortage as they always did.
const planGated=ordinary&&!task4a&&!providerExecution;
let deliveryBounds=null,forecastRules=!planGated;
const stopBeforeGrant=(detail,capacity)=>{
 const stop=nativeStop({kind:'capacity_not_guaranteed',phase:'pregrant',detail});
 const evidencePath=process.env.KATIE_NATIVE_EVIDENCE_FILE;
 if(evidencePath&&evidencePath.startsWith(process.env.RUNNER_TEMP+'/'))
  writeFileSync(evidencePath+'.diagnostics.json',JSON.stringify({version:NATIVE_EXECUTION_EVIDENCE_VERSION,runId:process.env.GITHUB_RUN_ID,taskId:proof.taskId,phases:[],snapshots:[],scope:[],completed:false,
   failure:'NATIVE_CAPACITY_NOT_GUARANTEED: '+stop.detail,stop,...(capacity?{deliveryCapacity:capacity}:{})})+'\n',{mode:0o600});
 throw nativeStopError('capacity_not_guaranteed','pregrant',detail);
};
if(planGated){
 let planDeclared=approval.developer_authority?.delivery!=null||approval.developer_authority?.deliveryAuthorization!=null;
 try{deliveryBounds=readNativeDeliveryPlan(approval.developer_authority);}catch{deliveryBounds=null;planDeclared=true;}
 if(!deliveryBounds&&planDeclared)stopBeforeGrant('the approval carries no enforceable delivery plan');
 let capacity,functionAbsent=false;
 try{
  const {data,error}=await db.rpc('developer_delivery_capacity',{p_task:proof.taskId});
  if(error){functionAbsent=nativeCapacityFunctionAbsent(error);throw Error('capacity query failed');}
  capacity=data;
 }catch{capacity={guaranteed:false,shortages:[{ledger:'capacity.query',required:1,available:0}]};}
 if(!deliveryBounds&&functionAbsent){
  forecastRules=true;
  console.log('NATIVE_DELIVERY_CAPACITY='+JSON.stringify({regime:'forecast',reason:'this database predates delivery plans'}));
 }else{
  if(!deliveryBounds)stopBeforeGrant('the approval carries no enforceable delivery plan');
  const {plan:_plan,...logged}=capacity&&typeof capacity==='object'?capacity:{guaranteed:false};
  const line=JSON.stringify(logged);
  console.log('NATIVE_DELIVERY_CAPACITY='+(line.length>4000?line.slice(0,4000):line));
  if(logged.guaranteed!==true)stopBeforeGrant('delivery capacity is not guaranteed for the approved plan',JSON.parse(line.length>4000?'{}':line));
 }
}
if(proof.startupRecoveryId&&!productionRuntime)denied('startup recovery requires production runtime');
// A new attempt at a project continues what the attempt before it saved: its files are put into this workspace here, so
// finished work never depends on a worker choosing to take it over. A run with a checkpoint of its own has them already.
const continueProject=async()=>{
 if(!planGated||forecastRules||!proof.projectId)return '';
 const {data:runs,error}=await db.from('project_runs').select('mission_id,ordinal').eq('project_id',proof.projectId).eq('kind','development').order('ordinal',{ascending:false}).limit(12);
 if(error)denied('earlier attempts of the project unavailable');
 if(!runs.length)return '';
 const {data:jobs,error:failed}=await db.from('mission_assignments').select('id,mission_id').in('mission_id',runs.map(run=>run.mission_id)).eq('role','development');
 if(failed)denied('earlier attempts of the project unavailable');
 for(const run of runs)for(const job of jobs.filter(job=>job.mission_id===run.mission_id&&job.id!==proof.taskId&&/^[a-f0-9-]{36}$/.test(job.id))){
  const commit=execFileSync('git',[...protectedGitConfig,'for-each-ref','--sort=-creatordate','--count=1','--format=%(objectname)','refs/tags/katie-wip/'+job.id+'/'],{cwd:boundary.root,encoding:'utf8',timeout:20000}).trim();
  if(commit&&continueEarlierAttempt({workspace:boundary.root,context:wipContext,commit})){
   console.log('NATIVE_EARLIER_ATTEMPT_CONTINUED='+JSON.stringify({commit}));
   return 'EARLIER ATTEMPT: this checkout already holds the work that the previous attempt at this request saved (commit '+commit+'), as changes that are not committed yet. Read them with `git status --short` and `git diff`. Keep what is finished, do not write it again, and correct only what the request and its unresolved findings still ask for, and whatever of it breaks a rule of this request.';
  }
 }
 return '';
};
const earlierAttempt=recovery?'':await continueProject();
const providerRun={p_task:proof.taskId,p_scope:proof.scopeHash,p_run:process.env.GITHUB_RUN_ID};
const providerDeadline=providerExecution?Date.parse((await readOne('project_provider_execution','project_id',proof.projectId,'deadline')).deadline):null;
const assertProviderLive=async()=>{
 if(!(providerDeadline>Date.now()))throw Error('GATEWAY_EXECUTION_STOPPED');
 const {data,error}=await db.rpc('project_provider_dispatch_live',{p_task:providerRun.p_task,p_scope:providerRun.p_scope});
 if(error||data!==true)throw Error('GATEWAY_EXECUTION_STOPPED');
};
// The grant and the workflow run that receives it are recorded in one transaction, so the database knows from the first
// moment which run it has to hear from. A database from before this record issues the grant as it always did.
const issueOrdinaryGrant=async()=>{
 const grant={p_approval:proof.approvalId,p_task:proof.taskId,p_digest:tokenDigest(grantToken),p_release:process.env.GITHUB_SHA};
 const bound=await db.rpc('developer_issue_run_grant',{...grant,p_run:process.env.GITHUB_RUN_ID,p_attempt:Number(process.env.GITHUB_RUN_ATTEMPT||'1')});
 return bound.error&&nativeCapacityFunctionAbsent(bound.error)?await db.rpc('developer_issue_execution_grant',grant):bound;
};
const {data:grantResult,error:issueError}=providerExecution
 ?await db.rpc('project_provider_dispatch_start',providerRun)
 :ordinary
 ?await issueOrdinaryGrant()
 :proof.resourceAmendmentId
 ?await db.rpc('benchmark_issue_development_amendment_grant',{p_amendment:proof.resourceAmendmentId,p_digest:tokenDigest(grantToken),p_approval:proof.approvalId,p_task:proof.taskId,p_release:process.env.GITHUB_SHA})
 :proof.paidSuccessorId
 ?await db.rpc('benchmark_issue_development_paid_successor_grant',{p_successor:proof.paidSuccessorId,p_digest:tokenDigest(grantToken),p_approval:proof.approvalId,p_task:proof.taskId,p_release:process.env.GITHUB_SHA})
 :proof.pregrantRecoveryId
 ?await db.rpc('benchmark_issue_development_pregrant_recovery_grant',{p_recovery:proof.pregrantRecoveryId,p_digest:tokenDigest(grantToken),p_approval:proof.approvalId,p_task:proof.taskId,p_release:process.env.GITHUB_SHA})
 :proof.developmentRenewalId
 ?await db.rpc('benchmark_issue_development_renewal_grant',{p_renewal:proof.developmentRenewalId,p_digest:tokenDigest(grantToken),p_approval:proof.approvalId,p_task:proof.taskId,p_release:process.env.GITHUB_SHA})
 :proof.startupRecoveryId
 ?await db.rpc('benchmark_issue_startup_recovery_grant',{p_recovery:proof.startupRecoveryId,p_digest:tokenDigest(grantToken),p_approval:proof.approvalId,p_task:proof.taskId,p_release:process.env.GITHUB_SHA})
 :await db.rpc('benchmark_issue_execution_grant',{
 p_owner:approval.owner_id,p_actor:approval.actor_id,p_chat:approval.chat_id,
 p_trial:proof.trialId,p_approval:proof.approvalId,
 p_repository:approval.repository,p_model:approval.model,
 p_epoch:1,p_deadline:approval.deadline,p_digest:tokenDigest(grantToken)
});
const grantId=(ordinary||proof.startupRecoveryId||proof.developmentRenewalId)?grantResult?.grantId:grantResult;
const executionEpoch=(ordinary||proof.startupRecoveryId||proof.developmentRenewalId)?grantResult?.executionEpoch:1;
if(planGated&&/^DELIVERY_CAPACITY_NOT_GUARANTEED\b/.test(String(issueError?.message??'')))stopBeforeGrant('the execution grant was refused: delivery capacity is not guaranteed');
if(issueError||(providerExecution?grantResult!==true:typeof grantId!=='string'||!Number.isSafeInteger(executionEpoch)||executionEpoch<1))denied('atomic owner execution claim rejected');
forecastGrantId=grantId;
const clientToken=randomBytes(32).toString('base64url');
const root=mkdtempSync(join(tmpdir(),'katie-trusted-gateway-'));
const writerHome=join(root,'writer-home');mkdirSync(writerHome,{mode:0o700});
const workerRequestFile=workerRequestView?join(root,'worker-request.md'):requestFile;
if(workerRequestView)writeFileSync(workerRequestFile,workerRequestView.text,{mode:0o400,flag:'wx'});
const evidencePath=process.env.KATIE_NATIVE_EVIDENCE_FILE;
const diagnostics={version:NATIVE_EXECUTION_EVIDENCE_VERSION,runId:process.env.GITHUB_RUN_ID,taskId:proof.taskId,phases:[],snapshots:[],scope:[],completed:false,lifecycleEvidence:priorLifecycleEvidence,repairIterations:priorRepairIterations,capacityForecasts:[latestCapacityForecast],capacityObservations};
if(workerRequestView)diagnostics.workerRequest=workerRequestView.metrics;
const diagnosticSecrets=[providerKey,serviceKey,signingKey,grantToken,clientToken,process.env.GH_TOKEN];
const snapshot=label=>diagnostics.snapshots.push({label,...worktreeEvidence(boundary.root,diagnosticSecrets)});
// The complete file takes the place of the earlier one in one step, so a host that is killed here leaves one of the two.
const saveDiagnostics=()=>{
 if(!(evidencePath&&evidencePath.startsWith(process.env.RUNNER_TEMP+'/')))return;
 const file=evidencePath+'.diagnostics.json';
 writeFileSync(file+'.part',JSON.stringify(diagnostics)+'\n',{mode:0o600});renameSync(file+'.part',file);
};
snapshot('initial');saveDiagnostics();
const git=(...args)=>execFileSync('git',[...protectedGitConfig,...args],{cwd:boundary.root,encoding:'utf8',timeout:20000}).trim();
let trustedCheckpointSha=git('rev-parse','HEAD');
let activeWipPhase=null,lastCompleted=recovery?.checkpointEvidence??recovery?.lastCompleted??{checkpointSha:trustedCheckpointSha};
let retainedVisualEvidence=restoredVisualEvidence,activeVisualReview=null;
const imageProvenance=({mimeType,sha256,bytes})=>Boolean(activeVisualReview&&['review','final-review'].includes(activeVisualReview.phase)&&git('rev-parse','HEAD')===activeVisualReview.evidence.manifest.headSha&&mimeType==='image/jpeg'&&activeVisualReview.evidence.images.some(image=>image.sha256===sha256&&image.bytes===bytes));
imageProvenance.accepted=images=>{if(!activeVisualReview||!Array.isArray(images)||images.some(image=>!imageProvenance(image)))denied('visual image response lost its trusted review binding');for(const image of images)activeVisualReview.acceptedHashes.add(image.sha256);};

if(recovery){diagnostics.recovery={verification:'unverified',phase:recovery.phase,checkpointSha:recovery.checkpointSha,completedCheckpointSha:trustedCheckpointSha};saveDiagnostics();}
const wip=createNativeWipCheckpointer({workspace:boundary.root,tempRoot:root,
 toolsRoot:join(process.env.RUNNER_TEMP,'project-tools'),requestFile,context:wipContext,
 identity:{taskId:proof.taskId,projectId:proof.projectId,trialId:ordinary||providerExecution?null:proof.trialId,...(providerExecution?{authorityKind:'provider-execution'}:ordinary?{authorityKind:'ordinary-developer'}:{}),
  ...(!providerExecution?{approvalId:proof.approvalId,grantId,executionEpoch}:{}),approvedScopeHash:project.approved_hash,
  runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT||'1'},
 secrets:diagnosticSecrets,expectedHead:()=>trustedCheckpointSha,leaveOutRefused:planGated});
const preserveWip=()=>{
 if(!activeWipPhase)return;
 try{
  const checkpoint=wip.save({...activeWipPhase,lastCompleted});
  if(checkpoint){diagnostics.wipCheckpoint=checkpoint;saveDiagnostics();}
 }catch(error){
  diagnostics.wipFailure='NATIVE_WIP_CHECKPOINT_DENIED';delete diagnostics.wipFailureDetail;
  if(error?.code==='NATIVE_WIP_METADATA_LIMIT'&&Number.isSafeInteger(error.bytes)&&error.limit===24000)
   diagnostics.wipFailureDetail={code:error.code,bytes:error.bytes,limit:error.limit};
  saveDiagnostics();throw Error('NATIVE_WIP_CHECKPOINT_DENIED'+(diagnostics.wipFailureDetail?': metadata '+diagnostics.wipFailureDetail.bytes+' bytes exceeds '+diagnostics.wipFailureDetail.limit:'') );
 }
};
// A change outside the approved paths never leaves the runner. During a writing turn the checkpointer leaves it out of the
// saved work. When the turn ends it is put back here, so one misplaced file does not cost the work of the whole turn. The
// checkpointer and the scope tools still decide about what remains. When the discard itself fails, the scope tools
// refuse the candidate, as before.
let discarded=[];
const discardRefused=phase=>{
 try{
  const paths=JSON.parse(execFileSync('node',[join(process.env.RUNNER_TEMP,'project-tools','project-scope.mjs'),requestFile,'--discard-refused'],{cwd:boundary.root,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']}));
  if(!paths.length)return;
  const names=paths.slice(0,40).map(path=>sanitizeEvidence(path,diagnosticSecrets,200));
  discarded=[...new Set([...names,...discarded])].slice(0,40);
  diagnostics.discarded=[...(diagnostics.discarded??[]),{phase,count:paths.length,paths:names}].slice(-12);
  console.log('NATIVE_CHANGES_PUT_BACK='+JSON.stringify({phase,count:paths.length}));
 }catch(error){diagnostics.discardFailure=sanitizeEvidence(error.stderr?.toString()||error.message,diagnosticSecrets,240);}
};
const discardNote=()=>discarded.length?'The host put back these changes because the paths are outside the approved scope or protected. They are not part of the candidate. Do not make them again; keep everything the work needs inside the approved paths: '+JSON.stringify(discarded)+'\n\n':'';
// A granted run that ends unfinished always leaves a checkpoint of its own. A run that saved none, and whose
// workspace still stands at the commit it started from, records the position it started from as a boundary: the
// unchanged source, or the unfinished work it restored when no phase came to continue that work.
const startCheckpointSha=trustedCheckpointSha;
const preserveRunPosition=()=>{
 if(typeof grantId!=='string'||diagnostics.completed||diagnostics.wipCheckpoint||diagnostics.wipFailure||trustedCheckpointSha!==startCheckpointSha)return;
 const state=worktreeEvidence(boundary.root,diagnosticSecrets);
 if(state.unavailable||state.head!==startCheckpointSha)return;
 if(!state.status.every(path=>path==='?? AGENT_REQUEST.md')&&!((recovery||earlierAttempt)&&!activeWipPhase))return;
 activeWipPhase={phase:activeWipPhase?.phase??recovery?.phase??'implementation',reviewFindings:activeWipPhase?.reviewFindings??recovery?.reviewFindings??'',boundary:true};
 preserveWip();
};
// From here on the run has its checkpointer: a failure while the host prepares the run is recorded like a
// failure of the run itself, with its stop and its position.
let runHandled=false;
try{
const {readVisualEvidence,createVisualComparison,bindVisualReview,assertVisualReviewAvailable}=await import(pathToFileURL(join(process.env.RUNNER_TEMP,'project-tools','project-visual-check.mjs')).href);
const commitCandidate=(label)=>{
  if(git('rev-parse','HEAD')!==trustedCheckpointSha)
   denied('native agent changed protected Git commit ancestry');
  rmSync(join(process.cwd(),'AGENT_REQUEST.md'),{force:true});
  git('add','-A');
  const toolsRoot=process.env.RUNNER_TEMP;
  if(!toolsRoot)denied('trusted scope tools unavailable');
  snapshot('before-scope');
  try{execFileSync('node',[join(toolsRoot,'project-tools','project-scope.mjs'),requestFile],{cwd:boundary.root,timeout:20000,stdio:'pipe'});diagnostics.scope.push({passed:true});}
  catch(error){const detail=sanitizeEvidence(error.stderr?.toString()||error.message,diagnosticSecrets);diagnostics.scope.push({passed:false,detail});saveDiagnostics();throw Error('NATIVE_PROJECT_SCOPE_FAILED: '+detail);}
  execFileSync('node',[join(toolsRoot,'project-tools','recovery-scope.mjs'),requestFile],{cwd:boundary.root,timeout:20000,stdio:'inherit'});
  if(!git('diff','--cached','--name-only'))return trustedCheckpointSha;
  git('-c','user.name=katie-native-checkpoint','-c','user.email=katie-native-checkpoint@users.noreply.github.com','commit','-m',label);
  const sha=git('rev-parse','HEAD');
  // Scope-verified checkpoint persists outside the short-lived runner before
  // another metered phase begins. GitHub credentials stay in the trusted host.
  git('push','origin',`HEAD:refs/heads/${checkpointBranch}`);
  trustedCheckpointSha=sha;
  const measured=capacityObservations.at(-1);if(measured&&['implementation','repair'].includes(measured.stage)){measured.completed=true;capacityCompletedStages.add(measured.stage);}
  activeWipPhase=null;
  lastCompleted={...lastCompleted,checkpointSha:sha};
  return sha;
};
const sockdir=join(root,'sock'),socket=join(sockdir,'gateway.sock');
mkdirSync(sockdir,{mode:0o700});
const perRequestCap=providerExecution?null:task4aSuccessorRequestCap({approval,defaultCap:Math.min(120000,Number(approval.max_tokens),Number(account.cap_tokens))});
if(!providerExecution&&(!Number.isSafeInteger(perRequestCap)||perRequestCap<=0))denied('invalid frozen request reservation');
const providerAbort=providerExecution?new AbortController():null;
// How the worker of a run under a delivery plan works; every other run keeps the plain session.
const worker=planGated&&!forecastRules?NATIVE_WORKER:null;
const upstream=createResponsesProvider({apiKey:providerKey,usageOptional:providerExecution,signal:providerAbort?.signal,...(worker?{replySeconds:worker.replySeconds,pauses:worker.pauses,fetchImpl:patientFetch}:{})});
let gatewayFailure=null,creditCode=null,capacityPhase=null,capacityReceipts=[];
const recordProviderRequest=async ({id,operation,hash},receipt)=>{
 const {data,error}=await db.rpc('project_provider_request',{p_job:providerRun.p_task,p_attempt:providerRun.p_run,p_scope:providerRun.p_scope,
  p_request:id,p_operation:operation,p_hash:hash,...(receipt?{p_receipt:receipt}:{})});
 if(error||data!==true)throw Error('GATEWAY_EXECUTION_STOPPED');
};
const providerExecutionForward=providerExecution?providerExecutionForwarder({
 assertLive:assertProviderLive,upstream,begin:recordProviderRequest,resolve:recordProviderRequest,imageProvenance,
 observe:({providerRequestId,actualTokens})=>{
  const usage=diagnostics.providerUsage??={responses:0,observedTokens:0,unknownUsage:0,receipts:[]};
  usage.responses++;
  if(actualTokens===null)usage.unknownUsage++;else usage.observedTokens+=actualTokens;
  if(usage.receipts.length<256)usage.receipts.push({providerRequestId,actualTokens});
  saveDiagnostics();
 },
 stop:async error=>{
  diagnostics.providerFailure=sanitizeEvidence(error.message,diagnosticSecrets,200);saveDiagnostics();
  const stopped=await db.rpc('project_provider_dispatch_stop',providerRun);
  if(stopped.error||stopped.data!==true)denied('provider failure stop could not be recorded');
 }
}):undefined;
// Forecast rules only: a run without a delivery plan pauses at a forecast shortage and
// asks the owner. A delivery plan is guaranteed in full before the run starts, so a
// plan-gated run never pauses here.
const pauseForCapacity=(phase,findings='')=>{
 if(!forecastRules)return;
 const preflight=latestCapacityForecast?.nativePreflight;
 if(latestCapacityForecast?.status!=='insufficient'&&!['blocked','unavailable'].includes(preflight?.status))return;
 activeWipPhase={phase,reviewFindings:findings,boundary:true};
 preserveWip();
 diagnostics.ownerApprovalRequired={phase,shortages:[...new Set([...(latestCapacityForecast.shortages??[]),...(preflight?.shortages??[])])],checkpointSha:diagnostics.wipCheckpoint?.checkpointSha,...(preflight?{nativePreflight:preflight}:{})};
 saveDiagnostics();
 throw Error(preflight?.status==='unavailable'?'NATIVE_OWNER_APPROVAL_REQUIRED: delegated capacity evidence unavailable; checkpoint preserved':'NATIVE_OWNER_APPROVAL_REQUIRED: lifecycle capacity shortage; checkpoint preserved');
};
// Plan bounds: per-phase call/token caps are enforced by the gateway, the run deadline
// by the phase/verification start gates and the stop timer below.
const phaseBudget=createNativePhaseBudget();
const authorityEndsAt=Date.parse(approval?.deadline);
const runDeadline=deliveryBounds?createNativeRunDeadline({startedAt:runStartedAt,timeoutSeconds:deliveryBounds.timeoutSeconds,authorityEndsAt:Number.isFinite(authorityEndsAt)?authorityEndsAt:null}):null;
let stopPhase='implementation';
const server=createNativeHttpBridge({
 beforeRequest:preserveWip,phaseBudget,worker,
 onFailure:(classification,providerCode)=>{if(gatewayFailure===null&&classification==='provider-credit')creditCode=providerCode;gatewayFailure??=classification;},
 // A writing round of a delivery plan that reaches its call or token cap ends as a finished
 // turn; reviews and runs without a plan keep the stop.
 roundEnd:()=>planGated&&!forecastRules&&['implementation','repair'].includes(capacityPhase),
 requireInputCount:true,
 db,grantToken,trialId:ordinary?null:proof.trialId,developerProjectId:ordinary?project.id:null,task4a,executionEpoch,
 providerNamespace:'openai-responses',upperTokens:perRequestCap,successorEnvelope:approval?.developer_authority?.task4aSuccessorEnvelope,providerExecutionForward,
 upstream,clientToken,fullMission:true,imageProvenance,
 recordReceipt:async({requestKey,operationId,namespace,providerRequestId,actualTokens,usage})=>{
  const settle=()=>db.rpc(task4a?'task4a_native_reconcile_provider_usage':'benchmark_reconcile_provider_usage',{
   p_call:requestKey,p_linked:true,
   p_provider_request:providerRequestId,p_usage:usage
  });
  // The reply is there and paid for, and the same settlement gives the same answer however often it is asked. Under a delivery
  // plan it is asked again when the database did not answer. Without any answer the call keeps its reservation.
  let settled=await settle();
  for(const pause of worker?.pauses??[]){
   if(!settled.error||settled.status!==0&&!(settled.status>=500))break;
   await new Promise(resolve=>setTimeout(resolve,pause*1000));settled=await settle();
  }
  const {data,error}=settled;
  if(error||!['settled','overrun'].includes(data))throw Error('NATIVE_LINKED_RECEIPT_NOT_RECONCILED');
  lastCompleted={...lastCompleted,modelCall:{requestKey,operationId,actualTokens,settlement:data}};
  if(capacityPhase&&data==='settled')capacityReceipts.push({operationId,inputTokens:usage?.input_tokens,outputTokens:usage?.output_tokens});
 }
});
let child=null,stopTimer=null,providerDeadlineTimer=null;
runHandled=true;
try{
 await new Promise(resolve=>server.listen(socket,resolve));
 if(providerExecution)providerDeadlineTimer=setTimeout(()=>{
  gatewayFailure??='host-stop';providerAbort.abort();child?.kill('SIGKILL');
 },Math.max(0,providerDeadline-Date.now()));
 const runPhase=async(phase,findings='')=>{
  // All phases reuse the SAME server-side grant and per-request atomic meter.
  // A fresh Codex process/thread is required for independent reviews.
  const supplied=phase==='implementation'?earlierAttempt:findings;
  if(supplied)writeFileSync(join(root,'review-findings.txt'),(phase==='repair'?discardNote():'')+supplied,{mode:0o600});
  const reviewing=phase==='review'||phase==='final-review';
  const reviewedHeadSha=reviewing?git('rev-parse','HEAD'):null;
  const visual=reviewing&&retainedVisualEvidence?.evidence.manifest.headSha===reviewedHeadSha?retainedVisualEvidence:null;
  assertVisualReviewAvailable(phase,lastCompleted.verification,visual);
  const visualPhase=visual?{phase,evidence:readVisualEvidence(visual.directory,{projectId:proof.projectId,headSha:reviewedHeadSha,contractHash:proof.contractHash}),acceptedHashes:new Set()}:null;
  activeVisualReview=visualPhase;
  activeWipPhase={phase,reviewFindings:findings,...(reviewing?{boundary:true}:{})};
  const command='socat TCP-LISTEN:43181,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/gateway/gateway.sock & p=$!; trap "kill $p 2>/dev/null || :" EXIT; node /trusted/native-development-child.mjs';
  const args=sharedNativeContainerArgs({
   workspace:boundary.root,socketDir:sockdir,arm:'full',phase,command,
   readOnly:reviewing,
   extraMounts:[
    ...protectedNativeMounts(boundary),
    ...delegatedSourceMounts,
    '--dir','/trusted',
    '--ro-bind',childFile,'/trusted/native-development-child.mjs',
    '--ro-bind',join(process.env.RUNNER_TEMP,'native-host','native-execution-evidence.mjs'),'/trusted/native-execution-evidence.mjs',
    '--ro-bind',join(process.env.RUNNER_TEMP,'native-host','shared-native-phase.mjs'),'/trusted/shared-native-phase.mjs',
    '--ro-bind',join(process.env.RUNNER_TEMP,'native-host','shared-native-policy.mjs'),'/trusted/shared-native-policy.mjs',
    ...(supplied?['--ro-bind',join(root,'review-findings.txt'),'/trusted/review-findings.txt']:[]),
    ...(visual?['--ro-bind',visual.directory,'/trusted/visual']:[]),
    '--ro-bind',workerRequestFile,'/trusted/AGENT_REQUEST.md',
    // The conversation of the writer, for its next phase of this run. The host never reads what lies there.
    ...(worker&&!reviewing?['--dir','/writer','--bind',writerHome,'/writer/home']:[])
   ],
   extraEnv:[
    '--setenv','KATIE_NATIVE_MODEL',providerExecution?PROVIDER_EXECUTION_MODEL:approval.model,
    '--setenv','KATIE_NATIVE_BRIDGE_TOKEN',clientToken,
    '--setenv','KATIE_NATIVE_BASELINE_SHA',proof.baselineSha
    ,...(visual?['--setenv','KATIE_NATIVE_VISUAL_REVIEW','1']:[])
    ,...(worker?['--setenv','KATIE_NATIVE_WORKER','1']:[])
    ,...(worker&&!reviewing?['--setenv','KATIE_NATIVE_WRITER_HOME','/writer/home']:[])
    // Under a delivery plan, a writing turn that left nothing to commit is followed up (same phase
    // instance, same caps) before the lifecycle judges its progress.
    ,...(planGated&&!forecastRules&&!reviewing?['--setenv','KATIE_NATIVE_UNCHANGED_FOLLOW_UP','1','--setenv','KATIE_NATIVE_WRITE_SCOPE',JSON.stringify(wipContext.allowedPaths)]:[])
    ,...(planGated&&!forecastRules&&Number.isSafeInteger(phaseBudget.snapshot()?.maxCalls)?['--setenv','KATIE_NATIVE_ROUND_CALLS',String(phaseBudget.snapshot().maxCalls)]:[])
   ]
  });
  child=spawn('bwrap',args,{env:{PATH:process.env.PATH||''},stdio:['ignore','pipe','pipe']});
  let output='',pending='';
  const phaseEvidence={phase,events:[],dropped:0};diagnostics.phases.push(phaseEvidence);
  child.stdout.on('data',x=>{output=(output+x).slice(-192*1024);pending=(pending+x).slice(-192*1024);let newline;while((newline=pending.indexOf('\n'))>=0){const line=pending.slice(0,newline);pending=pending.slice(newline+1);if(line.startsWith('NATIVE_EXECUTION_EVENT=')){try{const event=JSON.parse(line.slice('NATIVE_EXECUTION_EVENT='.length));if(event.itemType==='agent_message'&&event.event==='item.completed')phaseEvidence.finalMessage=sanitizeEvidence(event.message,diagnosticSecrets);if(['turn.failed','turn.completed','error'].includes(event.event))phaseEvidence.terminalEvent=event.event;if(phaseEvidence.events.length<120)phaseEvidence.events.push(JSON.parse(JSON.stringify(event,(_key,value)=>typeof value==='string'?sanitizeEvidence(value,diagnosticSecrets):value)));else phaseEvidence.dropped++;}catch{}saveDiagnostics();}}});
  child.stderr.on('data',x=>{phaseEvidence.stderr=sanitizeEvidence(x.toString(),diagnosticSecrets);saveDiagnostics();});
  const outcome=await new Promise((resolve,reject)=>{
   child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));
  });
  activeVisualReview=null;
  child=null;phaseEvidence.outcome=outcome;snapshot('after-'+phase);
  if(planGated&&!reviewing)discardRefused(phase);
  saveDiagnostics();
  preserveWip();
  if(outcome.code!==0||providerExecution&&gatewayFailure)throw Object.assign(new Error('NATIVE_HOST_DENIED: native '+phase+' failed; evidence retained'),{nativeChildOutcome:outcome});
  lastCompleted={...lastCompleted,phase};
  if(!reviewing){phaseEvidence.session=output.split('\n').findLast(line=>line.startsWith('NATIVE_WRITER_SESSION='))?.slice(22);return null;}
  const marker=output.split('\n').filter(x=>x.startsWith('NATIVE_REVIEW_RESULT=')).at(-1);
  if(!marker)denied('missing independent '+phase+' decision');
  let decision;try{decision=JSON.parse(marker.slice('NATIVE_REVIEW_RESULT='.length))}
  catch{denied('invalid independent review output')}
  if(decision.phase!==phase||!['pass','changes_requested'].includes(decision.verdict)||
     typeof decision.findings!=='string'||!decision.findings.trim())
    denied('invalid independent review verdict');
  decision.approvedTestChanges=approvedTestChanges(decision.findings);
  decision.findings=sanitizeEvidence(decision.findings,diagnosticSecrets,12000);
  if(visualPhase){
   decision.visualEvidence=bindVisualReview(visualPhase.evidence,decision,visualPhase.acceptedHashes);
   // Preserve complete profile findings in visualEvidence; the lifecycle passes
   // them separately to repair without overflowing the 12KB prose contract.
   if(!decision.visualEvidence.passed)decision.verdict='changes_requested';
   delete decision.visualReview;
   phaseEvidence.visualEvidence=decision.visualEvidence;saveDiagnostics();
  }
  if(git('rev-parse','HEAD')!==reviewedHeadSha||git('status','--porcelain'))denied('review candidate changed');
  return {...decision,reviewedHeadSha};
 };
 const safelyRunPhase=async(phase,findings='',options={})=>{
  // Whether the grant is live, or null when the database gave no answer three times in a row. No answer is not a
  // stopped grant: it ends the run as an infrastructure failure, which its plan continues.
  const grantLive=async()=>{
   for(let attempt=1;;attempt++){
    const {data,error}=await db.rpc(task4a?'task4a_native_live':ordinary?'developer_gateway_execution_live':'benchmark_gateway_execution_live',{p_digest:tokenDigest(grantToken),...(ordinary?{p_project:project.id}:{p_trial:proof.trialId}),p_epoch:executionEpoch});
    if(!error)return data===true;
    if(attempt===3)return null;
    await new Promise(resolve=>setTimeout(resolve,attempt*2000));
   }
  };
  stopPhase=phase;
  if(providerExecution){if(proof.recovery&&phase!=='final-review')denied('checkpoint continuation is final-review only');await assertProviderLive();return runPhase(phase,findings);}
  if(phase==='repair'){for(const stage of ['repair','verification','final_review'])capacityCompletedStages.delete(stage);capacityNotRequiredStages.delete('repair');}
  const phaseLive=await grantLive();
  if(phaseLive!==true){
   activeWipPhase={phase,reviewFindings:findings,boundary:true};preserveWip();
   if(phaseLive===null)throw nativeStopError('infrastructure',phase,'native phase authority could not be read');
   denied('native phase authority stopped or expired');
  }
  await forecastCapacity(phase);diagnostics.capacityForecasts.push(latestCapacityForecast);diagnostics.capacityForecasts=diagnostics.capacityForecasts.slice(-12);saveDiagnostics();
  pauseForCapacity(phase,findings);
  // Retry only a positively identified process interruption. Any gateway denial,
  // uncertain upstream result, ordinary nonzero exit or intentional stop is final.
  for(let attempt=0;attempt<(ownerApprovedSuccessor?1:2);attempt++){
   try{
     capacityPhase=phase;capacityReceipts=[];const phaseStarted=Date.now();
     phaseBudget.begin({phase,budget:options?.budget,caps:options?.caps});
     const result=await runPhase(phase,findings);
     if(capacityReceipts.length&&capacityReceipts.every(r=>Number.isSafeInteger(r.inputTokens)&&Number.isSafeInteger(r.outputTokens))){
      capacityObservations.push({id:process.env.GITHUB_RUN_ID+':'+phase+':'+capacityReceipts[0].operationId,source:'verified_phase_receipts',cohort:project.approved_hash,
       binding:{projectId:project.id,scopeHash:project.approved_hash},stage:({'review':'initial_review','final-review':'final_review'})[phase]??phase,
       completed:['review','final-review'].includes(phase),calls:capacityReceipts.length,inputTokens:capacityReceipts.reduce((n,r)=>n+r.inputTokens,0),outputTokens:capacityReceipts.reduce((n,r)=>n+r.outputTokens,0),
       seconds:Math.ceil((Date.now()-phaseStarted)/1000),operationIds:capacityReceipts.map(r=>r.operationId)});
      capacityObservations.splice(0,Math.max(0,capacityObservations.length-64));saveDiagnostics();
     }
     if(['review','final-review'].includes(phase))for(const stage of phase==='review'?['initial_review']:['initial_review','final_review'])capacityCompletedStages.add(stage);
     capacityPhase=null;phaseBudget.end();return result;
    }
   catch(error){
    phaseBudget.end();
    if(ownerApprovedSuccessor||attempt!==0||!nativeChildInterruptionRetryable(error?.nativeChildOutcome,gatewayFailure))
     throw error;
    const {data:pending,error:ledgerError}=await db.from('benchmark_budget_calls')
      .select('id').eq('account_id',account.id)
      .in('state',['reserved','unresolved']).limit(1);
    if(ledgerError||!Array.isArray(pending)||pending.length)
     denied('native recovery requires authoritative reconciliation of pending provider charges');
    const stillLive=await grantLive();
    if(stillLive===null)throw nativeStopError('infrastructure',phase,'native recovery grant could not be read');
    if(stillLive!==true)denied('native recovery grant stopped or expired');
    // Only commit-stable source is eligible for retry; partial interrupted
    // edits are retained in separate unverified WIP tags before reset.
    // All new provider attempts still require fresh admission.
    snapshot('before-interruption-reset');saveDiagnostics();
    git('reset','--hard',trustedCheckpointSha);
    git('clean','-fd');snapshot('after-interruption-reset');saveDiagnostics();
    console.log('NATIVE_BOUNDED_CHILD_RECOVERY_FROM_COMMITTED_CHECKPOINT');
   }
  }
 };
 // An answer that shows a stop ends the run at once. An answer that could not be read is not a stop: every provider
 // call proves its live grant by itself, so the worker goes on, and only a bounded time without any answer ends the
 // run, as an infrastructure failure that its plan continues.
 let unreadableSince=null;
 stopTimer=setInterval(async()=>{
  try{
   // The graceful run deadline ends the running child; its work in progress is preserved by the host.
   if(runDeadline&&runDeadline.remainingSeconds()<=0){gatewayFailure??='deadline';child?.kill('SIGKILL');return;}
   if(providerExecution){await assertProviderLive();return;}
   const [g,p]=await Promise.all([
    readOne('benchmark_execution_grants','id',grantId,'stopped_at,revoked_at,deadline'),
    readOne('work_projects','id',proof.projectId,'status,deadline,approval_hash,approved_hash')
   ]);
   unreadableSince=null;
   if(g.stopped_at||g.revoked_at||new Date(g.deadline)<=new Date()||
      p.status!=='running'||new Date(p.deadline)<=new Date()||
      !p.approved_hash||p.approved_hash!==p.approval_hash){gatewayFailure??='host-stop';child?.kill('SIGKILL');}
  }catch{
   if(providerExecution)gatewayFailure??='host-stop';
   else{
    unreadableSince??=Date.now();
    if(Date.now()-unreadableSince<NATIVE_RUN_POLICY.authorityUnreadableSeconds*1000)return;
    gatewayFailure??='authority-unreadable';
   }
   providerAbort?.abort();child?.kill('SIGKILL');
  }
 },3000);
 // Run the existing trusted deterministic/build/browser verifier before the
 // one paid correction. Candidate commands remain inside its credential-free sandbox.
 // Development verifies what a change concerns: every stage, but of the suite only the related tests, counted from the last
 // commit that passed (the baseline in a new run) and with the files that failed last. `suite` is the complete suite, once.
 const related=planGated&&!forecastRules&&!verificationFirstCapability;
 let passedHead=wipContext.baseSha,failedTests=[];
 const verifyCandidate=async(candidateHead,scope=related?'related':'full')=>{
  stopPhase='verification';
  activeWipPhase={phase:'review',reviewFindings:lastCompleted.review?.findings??'',boundary:true};
  const output=join(root,'project-acceptance.json');
  const failure=join(root,'project-verification-failure.json');
  // A verifier that ends before it has a result must not be read as the one before it.
  for(const old of [output,failure,join(root,'project-verification.json')])rmSync(old,{force:true});
  const previousVisualEvidence=retainedVisualEvidence;
  if(scope!=='suite')retainedVisualEvidence=null;
  // The verifier runs the candidate's own tests in this workspace. Under a plan, a new file that they leave behind is no part
  // of the candidate and is removed again; what lay there before stays. An ignore file among them can hide others.
  const untracked=()=>planGated?execFileSync('git',[...protectedGitConfig,'ls-files','--others','--exclude-standard','-z'],{
   cwd:boundary.root,encoding:'utf8',timeout:20000,maxBuffer:64*1024*1024}).split('\0').filter(Boolean):[];
  const before=new Set(untracked());
  const verifier=spawn(process.execPath,[join(process.env.RUNNER_TEMP,'project-tools','project-ci.mjs'),'--request',requestFile,'--output',output,'--scope',scope,
   ...(scope==='related'?['--since',passedHead,'--tests',failedTests.join(',')]:[])],{
   cwd:boundary.root,timeout:NATIVE_RUN_POLICY.verificationTimeoutSeconds*1000,killSignal:'SIGKILL',env:{PATH:process.env.PATH||'',RUNNER_TEMP:process.env.RUNNER_TEMP,CI:'true'},stdio:['ignore','pipe','pipe']});
  child=verifier;let log='';
  for(const stream of [verifier.stdout,verifier.stderr])stream.on('data',x=>{log=(log+x).slice(-16000);});
  const code=await new Promise((resolve,reject)=>{verifier.once('error',reject);verifier.once('close',resolve);});child=null;
  for(let look=0;look<3;look++)for(const path of untracked())if(!before.has(path))rmSync(join(boundary.root,path),{recursive:true,force:true});
  const result={passed:code===0,scope,detail:sanitizeEvidence(log,diagnosticSecrets,12000)};
  // Structured verifier result (stages, failures, platform findings) when the verifier wrote one.
  const structured=boundVerificationResult(readVerificationResult({files:[join(root,'project-verification.json')],output:log,headSha:candidateHead}),{sanitize:text=>sanitizeEvidence(text,diagnosticSecrets,NATIVE_RUN_POLICY.structuredSummaryLimit)});
  if(structured){result.structured=structured;if(verificationInconclusive(result))result.inconclusive=true;}
  const sourceVisual=join(root,'project-visual-'+candidateHead);
  if(scope!=='suite'&&existsSync(join(sourceVisual,'manifest.json'))){
   const directory=mkdtempSync(join(process.env.RUNNER_TEMP,'native-visual-'+candidateHead+'-'));
   cpSync(sourceVisual,directory,{recursive:true});
   if(previousVisualEvidence&&previousVisualEvidence.evidence.manifest.headSha!==candidateHead)await createVisualComparison(directory,previousVisualEvidence.directory);
   const evidence=readVisualEvidence(directory,{projectId:proof.projectId,headSha:candidateHead,contractHash:proof.contractHash});
   retainedVisualEvidence={directory,evidence};
   result.visualEvidence={headSha:candidateHead,manifestHash:evidence.manifestHash,passed:evidence.manifest.passed,profiles:evidence.manifest.profiles.map(p=>({id:p.id,passed:p.passed,issues:p.issues,screenshot:p.screenshot}))};
  }
  failedTests=(structured?.stages??[]).filter(stage=>stage.id==='gate').flatMap(stage=>stage.failures??[]).map(failure=>failure.file).filter(file=>/^[\w./-]+$/.test(file??''));
  failedTests=[...new Set(failedTests)];
  if(result.passed)passedHead=candidateHead;
  if(result.passed)capacityCompletedStages.add('verification');else capacityCompletedStages.delete('verification');
  diagnostics.verification??=[];diagnostics.verification.push({head:candidateHead,...result});saveDiagnostics();
  if(gatewayFailure||code===null)denied('deterministic verification interrupted');
  // Without a result of its stages the verifier ended in its own preparation. Stages that stayed open are named by the lifecycle.
  if(!structured){
   let marker=null;try{marker=JSON.parse(readFileSync(failure,'utf8'));}catch{/* the verifier wrote none */}
   if(code===3||marker?.kind==='infrastructure')denied('deterministic verification infrastructure failed before candidate tests: '+String(marker?.stage??'preparation').slice(0,60));
  }
  return result;
 };
 // Ordinary projects use verified lifecycle checkpoints from their first execution.
 const qualifiedLifecycle=ordinary||providerExecution||continuation?.plan?.capacityRenewal===true||continuation?.plan?.version===7;
 // The restored checkpoint was recorded under another approval than the one this run executes under
 // (a new owner decision, or a continuation the database admitted): only then is a recorded stop
 // without progress retried. Runs outside a delivery plan keep the earlier rule.
 const freshRecoveryAuthority=Boolean(planGated&&!forecastRules&&recovery&&typeof priorVisualRecovery?.record?.approvalId==='string'&&
  typeof proof.approvalId==='string'&&priorVisualRecovery.record.approvalId!==proof.approvalId);
 const lifecycle=await executeNativeDevelopmentLifecycle({recovery,runPhase:safelyRunPhase,bounds:deliveryBounds,deadline:runDeadline,verifyFirst:!forecastRules,freshAuthority:freshRecoveryAuthority,observations:capacityObservations,commitCandidate,verifyCandidate:head=>verifyCandidate(head),qualifiedLifecycle,verificationFirstCapability,
  completeVerification:related?head=>verifyCandidate(head,'suite'):null,
  testChanges:head=>testChangesOf((...args)=>git(...args),wipContext.baseSha,head),
  maxRepairIterations:providerExecution?0:undefined,
  candidateIdentity:()=>git('rev-parse','HEAD^{tree}'),
  progressIdentity:head=>nativeProgressIdentity(git('ls-tree','-r',head),git('rev-parse',head+'^{tree}'),wipContext.allowedPaths),
  onIteration:evidence=>{diagnostics.repairIterations??=[];if(!diagnostics.repairIterations.some(old=>old.iteration===evidence.iteration&&old.candidateHead===evidence.candidateHead))diagnostics.repairIterations.push(evidence);diagnostics.repairIterations=diagnostics.repairIterations.slice(-64);saveDiagnostics();},
  onCompleted:(evidence,full)=>{diagnostics.lifecycleEvidence=full;lastCompleted={...lastCompleted,...evidence};if(evidence.verification?.head){const action=evidence.adaptiveRepair?.nextAction;activeWipPhase={phase:action==='repair'?'repair':action==='verification'?'review':action==='complete'?'final-review':action??'review',reviewFindings:evidence.review?.findings??'',boundary:true};preserveWip();if(recovery)capacityRecovery={...recovery,phase:activeWipPhase.phase,checkpointSha:diagnostics.wipCheckpoint?.checkpointSha??recovery.checkpointSha,lastCompleted:evidence};}if(evidence.repairPerformed!==true&&recovery?.phase!=='repair'&&evidence.review?.verdict==='pass'&&evidence.verification?.passed)capacityNotRequiredStages.add('repair');}});
 stopPhase='completion';
 diagnostics.lifecycleEvidence={...diagnostics.lifecycleEvidence,lifecycle};
 lastCompleted={...lastCompleted,phase:'final-review',lifecycle:compactNativeLifecycle(lifecycle)};
 if(lifecycle.finalReview?.visualEvidence?.passed!==true||lifecycle.finalReview.visualEvidence.headSha!==lifecycle.candidateHead||lifecycle.finalReview.visualEvidence.contractHash!==proof.contractHash)denied('actual candidate screenshot review required for completion');
 await forecastCapacity('do_completion');diagnostics.capacityForecasts.push(latestCapacityForecast);saveDiagnostics();
 pauseForCapacity('do_completion');
 if(providerExecution)await assertProviderLive();
 if(!evidencePath||!evidencePath.startsWith(process.env.RUNNER_TEMP+'/'))
  denied('trusted evidence destination unavailable');
 writeFileSync(evidencePath,JSON.stringify({version:1,trialId:proof.trialId,taskId:proof.taskId,...(proof.continuationId?{continuationId:proof.continuationId}:{}),
  approvalId:proof.approvalId,projectId:proof.projectId,review:lifecycle.review,
  finalReview:lifecycle.finalReview,repairPerformed:lifecycle.repairPerformed,repairVerification:lifecycle.repairVerification,reviewRepair:lifecycle.reviewRepair,repairIterations:lifecycle.repairIterations,
  metered:!providerExecution,...(providerExecution?{authorityKind:'provider-execution'}:{}),completed:true,reviewedHeadSha:lifecycle.candidateHead})+'\n',{mode:0o600,flag:'wx'});
 diagnostics.completed=true;
 console.log(providerExecution?'NATIVE_PROVIDER_EXECUTION_REVIEW_COMPLETED':'NATIVE_METERED_REVIEW_AND_BOUNDED_REPAIR_COMPLETED');
 console.log('NATIVE_DEVELOPER_RETURNED_TO_EXISTING_TEST_REVIEW_PIPELINE');
}catch(error){
 diagnostics.failure=sanitizeEvidence(error.message,diagnosticSecrets);
 // Every blocked end carries one typed stop: kind, phase, whether the system may continue it, and the verifier summary.
 try{
  diagnostics.stop=nativeStop({kind:classifyNativeStop({error,gatewayFailure}),phase:error?.nativeStop?.phase??stopPhase,detail:creditCode?creditStopDetail(creditCode):diagnostics.failure,
   verification:verificationStopSummary(diagnostics.lifecycleEvidence?.verification)});
  saveDiagnostics();
  console.log('NATIVE_RUN_STOP='+JSON.stringify({kind:diagnostics.stop.kind,phase:diagnostics.stop.phase,continuable:diagnostics.stop.continuable}));
  if(diagnostics.lifecycleEvidence?.verification&&diagnostics.stop.verification)console.log('NATIVE_VERIFICATION_SUMMARY_TAIL\n'+verificationLogTail(diagnostics.lifecycleEvidence.verification));
 }catch{/* the stop record never masks the original failure */}
 throw error;
}finally{
 try{preserveWip();}catch{/* Failure is retained; never masks the original denial. */}
 try{preserveRunPosition();}catch{/* Failure is retained; never masks the original denial. */}
 // Upload only the exact capture needed by this durable checkpoint in the
 // bounded recovery artifact; the existing full screenshot history is retained.
 rmSync(join(process.env.RUNNER_TEMP,'native-recovery-visual-evidence'),{recursive:true,force:true});
 try{
  const record=diagnostics.wipCheckpoint,action=record?.lastCompleted?.adaptiveRepair?.nextAction??record?.phase;
  const verification=diagnostics.lifecycleEvidence?.verification;
  const previousReview=action==='verification'&&verification?.pending&&diagnostics.lifecycleEvidence?.review?.reviewedHeadSha!==verification.head?diagnostics.lifecycleEvidence?.review:undefined;
  if(record&&['review','final-review','repair','verification'].includes(action)&&(action!=='verification'&&verification?.visualEvidence||previousReview?.visualEvidence)){
   const staged=stageNativeVisualRecovery({record,verification,previousReview,temporaryRoot:process.env.RUNNER_TEMP});
   diagnostics.visualRecoveryArtifact={name:'native-recovery-visual-evidence',headSha:staged.evidence.manifest.headSha,manifestHash:staged.evidence.manifestHash};
  }
 }catch(error){diagnostics.visualRecoveryFailure=sanitizeEvidence(error.message,diagnosticSecrets,240);}
 snapshot('final');saveDiagnostics();
 if(stopTimer)clearInterval(stopTimer);
 if(providerDeadlineTimer)clearTimeout(providerDeadlineTimer);
 providerAbort?.abort();
 if(child&&!child.killed)child.kill('SIGKILL');
 await new Promise(resolve=>server.close(resolve));
 rmSync(root,{recursive:true,force:true});
}
}catch(error){
 // The run's own handlers were not reached: record the stop, the run's position and the final state here.
 if(!runHandled){
  try{
   diagnostics.failure=sanitizeEvidence(error.message,diagnosticSecrets);
   diagnostics.stop=nativeStop({kind:classifyNativeStop({error}),phase:error?.nativeStop?.phase??'implementation',detail:diagnostics.failure});
   saveDiagnostics();
   console.log('NATIVE_RUN_STOP='+JSON.stringify({kind:diagnostics.stop.kind,phase:diagnostics.stop.phase,continuable:diagnostics.stop.continuable}));
  }catch{/* the stop record never masks the original failure */}
  try{preserveRunPosition();}catch{/* Failure is retained; never masks the original denial. */}
  try{snapshot('final');saveDiagnostics();}catch{/* never masks the original failure */}
 }
 throw error;
}
