import {capacityProgress} from './native-capacity-forecast.mjs';
import {freshNativePhaseWork} from './native-phase-profile.mjs';
import {assessLifecycleCapacity,STAGES} from './lifecycle-capacity.mjs';
import {proposeLifecycleAmendment,deliveryOffer} from '../../lib/projects/lifecycle-authorization.mjs';
import {deliveryPlan,proposalValidUntil} from './delivery-plan.mjs';

// Validity of a forecast-based proposal of the benchmark arm, whose offer
// transaction accepts at most 24 hours. Developer tasks never take this path:
// their proposals carry a delivery plan and the delivery policy's validity.
export const BENCHMARK_PROPOSAL_VALIDITY_SECONDS=3600;

const bound=(record,b)=>Boolean(record)&&record.taskId===b.taskId&&record.projectId===b.projectId&&
 record.originalBaselineSha===b.baselineSha&&record.approvedScopeHash===b.scopeHash&&
 record.approvedScope?.contractHash===b.contractHash;

// Phase observations are accepted only when every operation they name is a
// distinct settled call of this task's model with matching provider usage.
function settledObservations(snapshot,observations){
 const calls=snapshot.snapshot?.calls,seen=new Set();
 if(!Array.isArray(calls)||!Array.isArray(observations))return [];
 return observations.filter(o=>{
  if(!o||!Array.isArray(o.operationIds)||o.operationIds.length!==o.calls||new Set(o.operationIds).size!==o.calls)return false;
  const rows=o.operationIds.map(id=>calls.find(c=>c.id===id));
  if(rows.some(c=>!c||c.state!=='settled'||c.model!==snapshot.model||!c.provider_usage||seen.has(c.id)))return false;
  if(rows.reduce((n,c)=>n+c.provider_usage.input_tokens,0)!==o.inputTokens||rows.reduce((n,c)=>n+c.provider_usage.output_tokens,0)!==o.outputTokens)return false;
  rows.forEach(c=>seen.add(c.id));return true;
 });
}

const size=value=>Array.isArray(value)?value.length:0;

/**
 * Size of the remaining work as the estimator reads it: the approved scope of
 * the authenticated record, the change already made against the baseline and
 * the size of the acceptance contract in the snapshot. No project-specific
 * knowledge: counts only.
 */
export function deliveryScope({snapshot,record,change,releaseTarget=null}){
 const specification=snapshot.scope?.specification,contract=snapshot.scope?.completionContract;
 const scenarios=Array.isArray(snapshot.acceptance?.scenarios)?snapshot.acceptance.scenarios:[];
 if(!change||!Number.isSafeInteger(change.changedFiles)||change.changedFiles<0||!Number.isSafeInteger(change.changedLines)||change.changedLines<0)
  throw Error('DELIVERY_PROPOSAL_UNAVAILABLE: change_size_unavailable');
 return {allowedPaths:size(record?.approvedScope?.allowedPaths)||size(contract?.allowedPaths)||size(specification?.allowedPaths),
  changedFiles:change.changedFiles,changedLines:change.changedLines,
  contract:{scenarios:scenarios.length,steps:scenarios.reduce((total,scenario)=>total+size(scenario?.steps),0),
   modelScenarios:size(specification?.game?.acceptance?.scenarios)||size(specification?.model?.scenarios),
   profiles:size(snapshot.acceptance?.profiles)||size(specification?.profiles)||1,
   requirements:size(specification?.requirements)||size(contract?.requirements)},
  ...(releaseTarget?{releaseTarget}:{})};
}

/**
 * Developer tasks: build the delivery plan for the remaining work and the
 * exact proposal payload the offer transaction accepts. The caller has
 * authenticated the checkpoint record; the snapshot comes from the locked
 * service-only accounting RPC and carries the delivery context. `now` only
 * sets the proposal's validity end; the plan itself reads no clock.
 */
export function deliveryProposalFromSnapshot({snapshot,record,checkpoint=null,observations=[],change,policy,now=Date.now(),releaseTarget=null}){
 const b=snapshot?.binding;
 if(!b||!bound(record,b))throw Error('Authenticated checkpoint binding differs');
 if(snapshot.authorityKind!=='ordinary-developer')throw Error('DELIVERY_PROPOSAL_UNAVAILABLE: authority_kind');
 const context=snapshot.deliveryContext;
 if(!context||context.version!=='delivery-context-v1'||!context.history||!context.prices)throw Error('DELIVERY_PROPOSAL_UNAVAILABLE: delivery_context_unavailable');
 const authenticated=checkpoint??{...record,scopeHash:record.approvedScopeHash,runId:String(record.runId)};
 const verified=settledObservations(snapshot,observations);
 const plan=deliveryPlan({checkpoint:authenticated,snapshot,history:{...context.history,phases:verified},
  scope:deliveryScope({snapshot,record,change,releaseTarget}),prices:context.prices,organization:context.organization??null,policy});
 const proposal=deliveryOffer({snapshot,checkpoint:authenticated,plan,expiresAt:proposalValidUntil({now,policy,platform:context.platform??null})});
 return {state:'awaiting_owner_approval',plan,proposal,observations:{offered:Array.isArray(observations)?observations.length:0,accepted:verified.length}};
}

// The caller authenticates the durable record using Task 1 before calling this
// adapter. Snapshot comes from the locked service-only accounting RPC.
// Benchmark arm only (forecast-based proposal); see deliveryProposalFromSnapshot.
export function lifecycleProposalFromSnapshot({snapshot,record,observations=[],pricing=snapshot?.pricing??null,now=Date.now(),validitySeconds=BENCHMARK_PROPOSAL_VALIDITY_SECONDS}) {
 const p=snapshot.position,b=snapshot.binding;
 if(!bound(record,b))throw Error('Authenticated checkpoint binding differs');
 if(!Number.isSafeInteger(validitySeconds)||validitySeconds<=0)throw Error('Proposal validity invalid');
 const action=record.lastCompleted?.adaptiveRepair?.version===2?record.lastCompleted.adaptiveRepair.nextAction:null;
 const requestedPhase=action==='complete'?'do_completion':action??record.phase;
 const progress=capacityProgress({binding:b,recovery:record,phase:requestedPhase});
 const completed=progress.completedStages,skippedRepair=progress.notRequiredStages.includes('repair'),phase=progress.phase;
 const verified=settledObservations(snapshot,observations);
 // A consumed ordinary approval authorizes one execution grant. Authenticated
 // failed-run recovery cannot issue it again even if resource ceilings have room.
 // Offer explicit owner renewal through the existing transaction, never a grant.
 const priorApproval=snapshot.snapshot.approval,priorTask=snapshot.snapshot.task;
 const needsAttemptAuthority=snapshot.authorityKind==='ordinary-developer'&&
  priorTask?.id===b.taskId&&priorTask.status==='blocked'&&priorTask.external?.receipt?.outcome==='BLOCKED'&&
  String(priorTask.external.receipt.run_id)===String(record.runId)&&
  priorApproval?.id===record.approvalId&&priorApproval.id===snapshot.approvalId&&Boolean(priorApproval.consumed_at)&&
  snapshot.snapshot.grants?.some(g=>g.id===record.grantId&&g.developer_approval_id===priorApproval.id&&g.mission_assignment_id===b.taskId);
 const assessment=assessLifecycleCapacity({binding:b,observedAt:now,cohort:b.scopeHash,
  progress:{source:'authenticated_recovery',binding:b,phase,completedStages:completed,notRequiredStages:skippedRepair?['repair']:[],checkpointSha:record.checkpointSha},
  work:{...freshNativePhaseWork,repairIterations:completed.includes('repair')||skippedRepair?0:1,additionalRepairIterations:0},observations:verified,
  pricing:{native:pricing},otherApiCostMicrousd:Object.fromEntries(Object.keys(STAGES).map(k=>[k,k==='browser_delivery'?null:'0'])),
  authorization:{source:'locked_lifecycle_authority_snapshot',live:!snapshot.revoked&&!snapshot.frozen&&p.expiresAt>now,
   executionAuthorized:needsAttemptAuthority?false:null,deadline:p.expiresAt,
   tokens:{cumulativeLimit:p.cumulativeTokens,accountEncumbered:p.accountEncumberedTokens,developmentLimit:p.developmentTokens,
    developmentEncumbered:p.developmentEncumberedTokens,completionReserveRemaining:p.completionTokens,assessmentReserveRemaining:p.assessmentTokens},
   calls:{developmentLimit:p.developmentCalls,developmentConsumed:p.developmentConsumedCalls,completionReserveRemaining:p.completionCalls,
    assessmentLimit:p.assessmentCalls,assessmentConsumed:p.assessmentConsumedCalls},
   money:{complete:true,ceilingMicrousd:p.ceilingMicrousd,exposureMicrousd:snapshot.exposureMicrousd}}});
 const current={...snapshot,checkpointSha:record.checkpointSha,proposalExpiresAt:now+validitySeconds*1000};
 return {assessment,...proposeLifecycleAmendment({assessment,current,now})};
}
