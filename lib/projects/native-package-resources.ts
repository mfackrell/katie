import {createHash} from 'node:crypto';
import type {LifecycleSnapshot,LifecycleProposal} from './lifecycle-owner-types';
import {canonical} from './contract';
import {PUBLISHED_EVIDENCE_RECHECK_MS} from '../models/published-evidence-window';

type Row=Record<string,unknown>;
export type RetainedCapacityWindow={kind:'retained-wip-window-v1';priorWindowId:string;priorDecisionId:string;priorReleaseSha:string;priorCutoff:string;priorCutoffMs:number;financialEventId:string;minimumSeconds:number;durationSeconds:86400;stateHash:string};
export type RetainedOwnerExceptionHandoff={exception:{id:string;project_id:string;origin_id:string;owner_id:string;reason:'resources'|'authority';status:'owner_required';detail:string;resolution:null;created_at:string};escalation:{decisionId:string;assignmentId:string;missionId:string;createdAt:string;command:{action:'escalate';exceptionId:string}}};
export type RetainedReentryPosition={ownerExceptionHandoff?:RetainedOwnerExceptionHandoff[];priorPlan:RetainedPackageStagePlan&{maxReservation:number;plannedCalls:number;plannedTokens:number;availableCalls:number;availableTokens:number;contingencyTokens:number};projectTokens:number;rootId:string;rootTokens:number;workerId:string;workerTokens:number;otherWorkerContractTokens:number;otherChildTokens:number;otherPackageTokens:number};
export type RetainedParentAmendment={projectTokens:{current:number;proposed:number};root:{id:string;current:number;proposed:number};worker:{id:string;current:number;proposed:number}};
export type NativePackageCapacity={
 rejectedReentry?:RetainedReentryPosition;
 window?:RetainedCapacityWindow;
 packageId:string;taskId:string;approvalId:string;accountId:string;failedRunId:string;
 developmentContractHash:string;packageContractHash:string;scopeHash:string;sourceStateHash:string;
 usage:{nativeTokens:number;smartTokens:number;calls:number;packageTokens?:number};
 current:{developmentTokens:number;packageTokens:number;nativeCalls:number};
 limits:Record<string,number|string>;
 reserves:{completionTokens:number;assessmentTokens:number;completionCalls:number;assessmentCalls:number};
 remaining?:Record<string,number>;
 commitments?:Record<string,number>;
 bounds:{maxDevelopmentTokens:number;maxPackageTokens:number};
 pricing:{rateMicrousdPerToken:number;maxCeilingMicrousd:number;perCallMicrousd:number};
};
export type NativePackageRepairResources={previousContractHash:string;previousPackageHash:string;
 developmentTokens:number;developmentCalls:number;packageTokens:number;reason:string};
export type NativePackageFailureCheckpoint=Row&{kind:string;taskId:string;projectId:string;approvalId:string;accountId:string;
 runId:string;scopeHash:string;releaseSha:string;admission:{reservationTokens:number;requestHash:string}};
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

export function nativePackageResourceInstruction(capacity:NativePackageCapacity,checkpoint:NativePackageFailureCheckpoint){
 if(checkpoint.taskId!==capacity.taskId||checkpoint.approvalId!==capacity.approvalId||checkpoint.accountId!==capacity.accountId||checkpoint.runId!==String(capacity.failedRunId)
  ||checkpoint.scopeHash!==capacity.scopeHash||!integer(checkpoint.admission?.reservationTokens)||checkpoint.admission.reservationTokens<1||!hash(checkpoint.admission.requestHash))
  throw Error('Authenticated native capacity failure changed');
 return '\nNATIVE PACKAGE RESOURCE DECISION: The existing attempt stopped at a verified native capacity denial before producing implementation changes. Its failure and every paid receipt remain recorded. The next operation is a bounded resource decision for the SAME task, package attempt and account. Do not create a replacement package/attempt, re-evaluate nonexistent implementation, or retry with unchanged inadequate resources. Return exactly one repair_package command, optionally followed by ready, with resources:{previousContractHash,previousPackageHash,developmentTokens,developmentCalls,packageTokens,reason}. Copy both hashes from the evidence. developmentTokens is the cumulative SMART development-role ceiling INCLUDING all prior conservative charges; developmentCalls is the cumulative native-provider call limit INCLUDING prior calls and EXCLUDING protected completion calls. packageTokens is its cumulative package ceiling, not new project authority. Retain the protected completion and assessment reserves, all other role contracts, scope, deadline, identities and historical charges. Size the remaining implementation, automated tests, independent native review and any bounded correction from actual request/context evidence; one denied request is only a lower bound, not a completion estimate. Unknown remaining work must be acknowledged in reason. You must explicitly choose resources; the application will not convert a plain repair_package into permission to increase limits. No owner or parent project ceiling changes are available. The database independently checks every current limit and receipt. Evidence: '+JSON.stringify({packageId:capacity.packageId,taskId:capacity.taskId,failedRunId:capacity.failedRunId,previousContractHash:capacity.developmentContractHash,previousPackageHash:capacity.packageContractHash,usage:capacity.usage,current:capacity.current,reserves:capacity.reserves,remaining:capacity.remaining,commitments:capacity.commitments,bounds:capacity.bounds,deniedRequest:checkpoint.admission});
}

export function nativePackageRepairCommand(capacity:NativePackageCapacity,checkpoint:NativePackageFailureCheckpoint,commands:unknown):Row&{resources:NativePackageRepairResources}{
 if(!Array.isArray(commands)||commands.length<1||commands.length>2||commands.length===2&&(commands[1]?.action!=='ready'||Object.keys(commands[1]).some(k=>k!=='action')))
  throw Error('Native capacity correction requires one explicit repair_package resource decision');
 const command=commands[0] as Row,resources=command?.resources as Row;
 if(command?.action!=='repair_package'||command.packageId!==capacity.packageId||Object.keys(command).some(k=>!['action','packageId','resources'].includes(k))||!resources||typeof resources!=='object'||Array.isArray(resources)
  ||Object.keys(resources).sort().join(',')!==['previousContractHash','previousPackageHash','developmentTokens','developmentCalls','packageTokens','reason'].sort().join(','))
  throw Error('Native capacity correction requires exact explicit resource fields');
 if(resources.previousContractHash!==capacity.developmentContractHash||resources.previousPackageHash!==capacity.packageContractHash
  ||!hash(resources.previousContractHash)||!hash(resources.previousPackageHash))throw Error('Native capacity correction contract changed');
 if(!integer(resources.developmentTokens)||!integer(resources.developmentCalls)||!integer(resources.packageTokens)
  ||resources.developmentTokens<capacity.current.developmentTokens||resources.developmentTokens<capacity.usage.smartTokens+checkpoint.admission.reservationTokens
  ||resources.developmentTokens>capacity.bounds.maxDevelopmentTokens||resources.developmentCalls<=capacity.usage.calls||resources.developmentCalls>10000
  ||resources.packageTokens<capacity.current.packageTokens||resources.packageTokens<resources.developmentTokens+capacity.reserves.completionTokens||resources.packageTokens>capacity.bounds.maxPackageTokens
  ||typeof resources.reason!=='string'||resources.reason.trim().length<1||resources.reason.length>2000)
  throw Error('Native capacity correction must fit current delegated bounds and the measured request with protected reserves');
 return command as Row&{resources:NativePackageRepairResources};
}

export function nativePackageLifecycleProposal(snapshot:LifecycleSnapshot,capacity:NativePackageCapacity,checkpoint:NativePackageFailureCheckpoint,resources:NativePackageRepairResources,now=Date.now(),retainedWindow?:RetainedCapacityWindow):Omit<LifecycleProposal,'checkpointSha'>&{checkpointSha:null}{
 if(snapshot.authorityKind!=='ordinary-developer'||snapshot.binding.taskId!==capacity.taskId||snapshot.accountId!==capacity.accountId
  ||snapshot.approvalId!==capacity.approvalId||snapshot.binding.scopeHash!==capacity.scopeHash||snapshot.revoked||snapshot.frozen
  ||checkpoint.taskId!==snapshot.binding.taskId||checkpoint.projectId!==snapshot.binding.projectId||checkpoint.accountId!==snapshot.accountId||checkpoint.approvalId!==snapshot.approvalId)
  throw Error('Current native package lifecycle authority changed');
 nativePackageRepairCommand(capacity,checkpoint,[{action:'repair_package',packageId:capacity.packageId,resources}]);
 return nativePackageLifecycleBody(snapshot,capacity,checkpoint,resources,now,retainedWindow);
}
// Even a same-rate verification changes the signed snapshot. A retained
// offer cannot be superseded while open. End review at the next evidence
// boundary, leaving execution authority and all locked checks untouched.
function retainedReviewExpiry(snapshot:LifecycleSnapshot,now:number){
 const normal=now+3600000;
 const pricing=snapshot.snapshot.pricing as Row|undefined;
 if(pricing?.status!=='verified'||!integer(pricing.verifiedAt))return normal;
 const due=pricing.verifiedAt+PUBLISHED_EVIDENCE_RECHECK_MS;
 if(now<due)return Math.min(normal,due);
 // The five-minute registry job can still be in flight. Bound that single
 // interval without generating five-minute offers during a provider outage.
 const firstPass=due+5*60*1000;
 return now<firstPass?firstPass:normal;
}
function nativePackageLifecycleBody(snapshot:LifecycleSnapshot,capacity:NativePackageCapacity,checkpoint:Row,resources:NativePackageRepairResources,now:number,retainedWindow?:RetainedCapacityWindow):Omit<LifecycleProposal,'checkpointSha'>&{checkpointSha:null}{
 const current=snapshot.position;
 const completionTokens=Math.max(current.completionTokens,capacity.reserves.completionTokens),assessmentTokens=Math.max(current.assessmentTokens,capacity.reserves.assessmentTokens);
 // A manager can retain fewer requested calls than the existing authorization.
 // Preserve the paid command literally and retain that already-authorized floor.
 const developmentTokens=resources.developmentTokens+completionTokens,developmentCalls=Math.max(resources.developmentCalls,capacity.current.nativeCalls)+current.completionCalls;
 const cumulativeTokens=developmentTokens+assessmentTokens;
 if(developmentTokens<current.developmentTokens||developmentCalls<current.developmentCalls||!integer(current.expiresAt)||(!retainedWindow&&current.expiresAt<=now)
  ||cumulativeTokens<current.cumulativeTokens||!hash(snapshot.snapshotHash)||!snapshot.scope||!snapshot.acceptance||!integer(current.assessmentCalls))throw Error('Native package proposal cannot reduce protected authority or extend an expired window');
 const rate=capacity.pricing?.rateMicrousdPerToken,ceiling=Math.max(Number(current.ceilingMicrousd),Math.ceil(cumulativeTokens*rate));
 if(!Number.isFinite(rate)||rate<=0||!Number.isSafeInteger(ceiling)||ceiling>capacity.pricing.maxCeilingMicrousd)
  throw Error('Native package proposal exceeds its verified existing monetary envelope');
 const proposal={version:'lifecycle-owner-proposal-v1' as const,kind:'proposal_not_authorization' as const,
  binding:snapshot.binding,snapshotHash:snapshot.snapshotHash,checkpointSha:null,
  scope:snapshot.scope,acceptance:snapshot.acceptance,currentPhase:'implementation',completed:[],remaining:['implementation','initial_review','repair','verification','final_review','do_completion','assessment','browser_delivery'],current,
  proposed:{cumulativeTokens,developmentTokens,developmentCalls,completionTokens,completionCalls:current.completionCalls,assessmentTokens,assessmentCalls:current.assessmentCalls,ceilingMicrousd:String(ceiling),expiresAt:retainedWindow?null:current.expiresAt,durationSeconds:retainedWindow?retainedWindow.durationSeconds:null,windowStartsAt:retainedWindow?'authenticated_commit' as const:'unchanged' as const},
  additions:{tokens:cumulativeTokens-current.cumulativeTokens,nativeCalls:developmentCalls-current.developmentCalls,developmentTokens:developmentTokens-current.developmentTokens,completionCalls:0,assessmentCalls:0,assessmentTokens:assessmentTokens-current.assessmentTokens},
  monetarySemantics:'Verified conservative pricing bounds this cumulative task allocation within the unchanged existing package and project monetary ceilings.',
  estimatedIncrementalMicrousd:null,conservativeIncrementalMicrousd:null,shortages:['nativeTokens','executionAuthority'],
  uncertainties:['The measured denied request is a lower bound, not a completion estimate.',resources.reason],
  evidence:[{source:'authenticated-native-package-capacity',packageId:capacity.packageId,sourceStateHash:capacity.sourceStateHash,resources,checkpoint}],guaranteedCompletion:false as const,
  expiresAt:retainedWindow?retainedReviewExpiry(snapshot,now):Math.min(now+3600000,current.expiresAt)};
 return {...proposal,id:createHash('sha256').update(canonical(proposal)).digest('hex')};
}

export type RetainedPackageCapacityCheckpoint=Row&{
 kind:'authenticated-retained-wip-capacity';version:1;retainedWip:Row;
 retainedDiagnosticsDigest:string;latestFailure:NativePackageFailureCheckpoint;capacitySourceStateHash:string;
};
export type RetainedPackageStagePlan={implementation:number;initialReview:number;repair:number;finalReview:number;flexibleCalls:number};

/** Pure proposal construction only. The retained checkpoint and the later
 * unchanged-source denial are separate evidence, never interchangeable.
 * A live owner decision must independently revalidate this exact proposal
 * under the database lock before any delegated resource amendment. */
export function retainedNativePackageLifecycleProposal(snapshot:LifecycleSnapshot,capacity:NativePackageCapacity,
 checkpoint:RetainedPackageCapacityCheckpoint,resources:NativePackageRepairResources,plan:RetainedPackageStagePlan,now=Date.now()):LifecycleProposal{
 const wip=checkpoint.retainedWip,failure=checkpoint.latestFailure,current=snapshot.position;
 const approval=snapshot.snapshot.approval as Row,authority=approval.developer_authority as Row|undefined;
 if(checkpoint.kind!=='authenticated-retained-wip-capacity'||checkpoint.version!==1||
  checkpoint.capacitySourceStateHash!==capacity.sourceStateHash||!hash(checkpoint.retainedDiagnosticsDigest)||
  !wip||wip.kind!=='native-unverified-wip'||wip.verification!=='unverified'||wip.authorityKind!=='ordinary-developer'||
  wip.phase!=='implementation'||wip.taskId!==capacity.taskId||wip.projectId!==snapshot.binding.projectId||
  wip.scopeHash!==capacity.scopeHash||wip.approvedScopeHash!==capacity.scopeHash||
  wip.completedCheckpointSha!==snapshot.binding.baselineSha||typeof wip.checkpointSha!=='string'||!/^[a-f0-9]{40}$/.test(wip.checkpointSha)||
  wip.checkpointSha===wip.completedCheckpointSha||String(wip.runId)===String(capacity.failedRunId)||
  !authority?.checkpoint||canonical(authority.checkpoint)!==canonical(wip)||failure?.kind!=='authenticated-clean-baseline'||
  failure.baselineSha!==wip.completedCheckpointSha||failure.settledTokens!==capacity.usage.nativeTokens||
  !hash(failure.accountingDigest)||!hash(failure.receiptHash)||
  current.outstandingMicrousd!=='0'||current.developmentConsumedCalls!==capacity.usage.calls||
  current.accountEncumberedTokens!==capacity.usage.nativeTokens)
  throw Error('Authenticated retained WIP and settled failure accounting required');
 nativePackageResourceInstruction(capacity,failure);
 const entries=snapshot.snapshot.calls;
 if(!Array.isArray(entries)||entries.length!==capacity.usage.calls||!entries.length||
  new Set(entries.map(c=>c.id)).size!==entries.length||entries.some(c=>!c.id||c.state!=='settled'||
   !integer(c.reserved_tokens)||!integer(c.actual_tokens)||c.actual_tokens<1||c.actual_tokens>c.reserved_tokens))
  throw Error('Complete settled request inventory required');
 const actual=entries.reduce((sum,c)=>sum+c.actual_tokens,0),conservative=entries.reduce((sum,c)=>sum+c.reserved_tokens,0);
 if(actual!==capacity.usage.nativeTokens||conservative>capacity.usage.smartTokens)
  throw Error('Settled history differs from delegated capacity');
 const keys=['implementation','initialReview','repair','finalReview','flexibleCalls'] as const;
 if(!plan||Object.keys(plan).sort().join(',')!==[...keys].sort().join(',')||
  keys.some(k=>!integer(plan[k])||plan[k]>10000||k!=='flexibleCalls'&&plan[k]<1))
  throw Error('Explicit bounded remaining-stage plan required');
 const plannedCalls=plan.implementation+plan.initialReview+plan.repair+plan.finalReview;
 const maxReservation=Math.max(failure.admission.reservationTokens,...entries.map(c=>c.reserved_tokens));
 const plannedTokens=plannedCalls*maxReservation,availableTokens=resources.developmentTokens-capacity.usage.smartTokens;
 const availableCalls=resources.developmentCalls-capacity.usage.calls;
 if(resources.developmentTokens<=capacity.current.developmentTokens||resources.developmentCalls<capacity.current.nativeCalls||
  resources.developmentCalls>10000-capacity.reserves.completionCalls||
  availableCalls!==plannedCalls+plan.flexibleCalls||!Number.isSafeInteger(plannedTokens)||availableTokens<plannedTokens||
  current.completionCalls<capacity.reserves.completionCalls||current.assessmentCalls===null||current.assessmentCalls<capacity.reserves.assessmentCalls)
  throw Error('Remaining stages must fit explicit conservative tokens and call slots with protected reserves');
 const window=capacity.window;
 if(window&&(window.kind!=='retained-wip-window-v1'||window.priorCutoffMs!==current.expiresAt||!hash(window.stateHash)||
  !integer(window.minimumSeconds)||window.minimumSeconds<1||window.minimumSeconds>=86400||window.durationSeconds!==86400))
  throw Error('Authenticated retained execution window differs');
 const renewWindow=window&&current.expiresAt-now<window.minimumSeconds*1000?window:undefined;
 const base=nativePackageLifecycleProposal(snapshot,capacity,failure,resources,now,renewWindow);
 const committed=Number(current.committedMicrousd),ceiling=Number(base.proposed.ceilingMicrousd);
 if(!integer(committed)||committed>ceiling)throw Error('Settled monetary position differs from proposed ceiling');
 const {id:discardedId,...body}=base;
 void discardedId;
 const proposal={...body,checkpointSha:wip.checkpointSha,shortages:renewWindow?[...body.shortages,'time']:body.shortages,
  conservativeIncrementalMicrousd:String(ceiling-committed),
  monetarySemantics:'Maximum new native-account exposure is the proposed cumulative ceiling less settled exposure. Existing parent and package monetary authority and per-call ceiling remain unchanged.',
  uncertainties:[...body.uncertainties,'The stage plan uses the largest authenticated prior reservation or denied request; it is a bounded planning estimate, not a completion guarantee. Flexible calls must share the remaining token contingency and are not independently guaranteed at the measured maximum.'],
  evidence:[{source:'authenticated-retained-wip-capacity',sourceStateHash:capacity.sourceStateHash,packageId:capacity.packageId,
   resources,checkpoint,plan:{...plan,maxReservation,plannedCalls,plannedTokens,availableCalls,availableTokens,contingencyTokens:availableTokens-plannedTokens},
   pricing:capacity.pricing,protectedReserves:capacity.reserves,...(renewWindow?{window:renewWindow}:{})}]};
 return {...proposal,id:createHash('sha256').update(canonical(proposal)).digest('hex')};
}


// Reuse the existing retained owner proposal and transaction for a rejected
// dirty implementation. This is NOT a clean-baseline capacity denial. Restore
// the previously approved remaining lifecycle allocation, not a smaller
// speculative plan. The parent token adjustment is explicit, minimal and
// contingent on the same authenticated owner decision; no money is added to
// the parent or package monetary envelope.
export type RejectedRetainedPackageCheckpoint=Row&{
 kind:'authenticated-retained-wip-capacity';version:1;retainedWip:Row;
 retainedDiagnosticsDigest:string;latestFailure:Row;lineage:Row;capacitySourceStateHash:string;
};
export function rejectedRetainedNativePackageLifecycleProposal(snapshot:LifecycleSnapshot,capacity:NativePackageCapacity,checkpoint:RejectedRetainedPackageCheckpoint,now=Date.now()):LifecycleProposal{
 const wip=checkpoint.retainedWip,failure=checkpoint.latestFailure,current=snapshot.position,reentry=capacity.rejectedReentry;
 const authority=(snapshot.snapshot.approval as Row).developer_authority as Row|undefined;
 const diagnostic=failure.diagnostic as Row|undefined,history=failure.history as Row|undefined;
 if(!reentry||!capacity.remaining||!capacity.commitments||snapshot.authorityKind!=='ordinary-developer'||snapshot.revoked||snapshot.frozen||
  snapshot.binding.taskId!==capacity.taskId||snapshot.binding.scopeHash!==capacity.scopeHash||snapshot.accountId!==capacity.accountId||snapshot.approvalId!==capacity.approvalId||
  checkpoint.kind!=='authenticated-retained-wip-capacity'||checkpoint.version!==1||checkpoint.capacitySourceStateHash!==capacity.sourceStateHash||
  !hash(checkpoint.retainedDiagnosticsDigest)||checkpoint.lineage.approvalId!==capacity.approvalId||!hash(checkpoint.lineage.lineageDigest)||
  !authority?.checkpoint||canonical(authority.checkpoint)!==canonical(wip)||wip.kind!=='native-unverified-wip'||wip.verification!=='unverified'||wip.phase!=='implementation'||
  wip.authorityKind!=='ordinary-developer'||wip.taskId!==capacity.taskId||wip.projectId!==snapshot.binding.projectId||wip.scopeHash!==capacity.scopeHash||
  wip.approvedScopeHash!==capacity.scopeHash||wip.completedCheckpointSha!==snapshot.binding.baselineSha||typeof wip.checkpointSha!=='string'||!/^[a-f0-9]{40}$/.test(wip.checkpointSha)||wip.checkpointSha===wip.completedCheckpointSha||
  checkpoint.lineage.retainedCheckpointSha!==wip.checkpointSha||failure.kind!=='authenticated-rejected-checkpoint'||failure.version!==1||
  failure.approvalId!==capacity.approvalId||failure.taskId!==capacity.taskId||failure.projectId!==snapshot.binding.projectId||failure.accountId!==capacity.accountId||
  failure.scopeHash!==capacity.scopeHash||failure.runId!==String(capacity.failedRunId)||failure.baselineSha!==wip.completedCheckpointSha||failure.settledTokens!==capacity.usage.nativeTokens||
  !hash(failure.accountingDigest)||!hash(failure.receiptHash)||diagnostic?.kind!=='rejected-retained-checkpoint-diagnostic'||diagnostic.retainedCheckpointSha!==wip.checkpointSha||
  diagnostic.runId!==failure.runId||!hash(diagnostic.artifactSha256)||!hash(diagnostic.diagnosticsDigest)||!Array.isArray(diagnostic.unauthorized)||!diagnostic.unauthorized.length||
  history?.code!=='NATIVE_WIP_CHECKPOINT_DENIED'||history.runId!==failure.runId||!hash(history.logDigest)||!integer(history.maxObservedReservation)||
  current.outstandingMicrousd!=='0'||current.developmentConsumedCalls!==capacity.usage.calls||current.accountEncumberedTokens!==capacity.usage.nativeTokens)
  throw Error('Authenticated rejected retained checkpoint and current authority required');
 const entries=snapshot.snapshot.calls as {id:string;state:string;reserved_tokens:number;actual_tokens:number}[];
 if(!Array.isArray(entries)||entries.length!==capacity.usage.calls||new Set(entries.map(c=>c.id)).size!==entries.length||entries.some(c=>!c.id||c.state!=='settled'||!integer(c.reserved_tokens)||!integer(c.actual_tokens)||c.actual_tokens<1||c.actual_tokens>c.reserved_tokens))
  throw Error('Complete settled retained request inventory required');
 const actual=entries.reduce((n,c)=>n+c.actual_tokens,0),reserved=entries.reduce((n,c)=>n+c.reserved_tokens,0);
 if(actual!==capacity.usage.nativeTokens||reserved>capacity.usage.smartTokens||capacity.usage.packageTokens!==capacity.usage.smartTokens)throw Error('Settled retained usage differs');
 const prior=reentry.priorPlan,keys=['implementation','initialReview','repair','finalReview','flexibleCalls'] as const;
 if(!prior||keys.some(k=>!integer(prior[k])||prior[k]>10000||k!=='flexibleCalls'&&prior[k]<1)||
  ![prior.maxReservation,prior.plannedCalls,prior.plannedTokens,prior.availableCalls,prior.availableTokens,prior.contingencyTokens].every(integer))
  throw Error('Previous authenticated completion plan unavailable');
 const plannedCalls=prior.implementation+prior.initialReview+prior.repair+prior.finalReview;
 const maxReservation=Math.max(history.maxObservedReservation,...entries.map(c=>c.reserved_tokens));
 if(prior.maxReservation!==maxReservation||prior.plannedCalls!==plannedCalls||prior.plannedTokens!==plannedCalls*maxReservation||
  prior.availableCalls!==plannedCalls+prior.flexibleCalls||prior.availableTokens!==prior.plannedTokens+prior.contingencyTokens||prior.contingencyTokens<maxReservation)
  throw Error('Previous completion plan no longer fits measured request evidence');
 const resources:NativePackageRepairResources={previousContractHash:capacity.developmentContractHash,previousPackageHash:capacity.packageContractHash,
  developmentTokens:capacity.usage.smartTokens+prior.availableTokens,developmentCalls:capacity.usage.calls+prior.availableCalls,
  packageTokens:capacity.usage.smartTokens+prior.availableTokens+capacity.reserves.completionTokens,
  reason:'Restore the previously authenticated remaining implementation, review, repair and final-review allocation, including its contingency, after the rejected checkpoint. No completion guarantee.'};
 const completion=capacity.reserves.completionTokens,assessment=capacity.reserves.assessmentTokens;
 const demand=resources.packageTokens+assessment-capacity.usage.smartTokens;
 const projectDelta=Math.max(0,demand-capacity.remaining.projectTokens);
 // Assessment plan/composition need their own SMART contracts after the
 // accepted package. Completed contract ceilings remain cumulative. Keep the
 // existing shared assessment reserve available in the worker delegation;
 // this does not add any native assessment tokens, calls or spending.
 const workerDelta=Math.max(0,resources.developmentTokens+reentry.otherWorkerContractTokens+assessment-reentry.workerTokens,
  prior.availableTokens+capacity.commitments.otherWorkerUnspentTokens+assessment-capacity.remaining.workerTokens);
 if(![projectDelta,workerDelta,reentry.projectTokens,reentry.rootTokens,reentry.workerTokens,reentry.otherWorkerContractTokens,reentry.otherChildTokens,reentry.otherPackageTokens].every(integer)||
  reentry.rootTokens!==reentry.projectTokens||!reentry.rootId||!reentry.workerId||reentry.rootId===reentry.workerId||
  resources.developmentTokens<capacity.current.developmentTokens||resources.packageTokens<capacity.current.packageTokens||resources.developmentCalls<capacity.current.nativeCalls||
  resources.packageTokens+reentry.otherPackageTokens>reentry.rootTokens+projectDelta||demand>capacity.remaining.parentTokens+projectDelta||
  reentry.workerTokens+workerDelta+reentry.otherChildTokens>reentry.rootTokens+projectDelta||
  resources.developmentCalls>10000-capacity.reserves.completionCalls||
  current.completionTokens!==completion||current.assessmentTokens!==assessment||current.completionCalls!==capacity.reserves.completionCalls||current.assessmentCalls!==capacity.reserves.assessmentCalls)
  throw Error('Restored plan exceeds the authenticated parent or protected allocation');
 const parentAmendment:RetainedParentAmendment={projectTokens:{current:reentry.projectTokens,proposed:reentry.projectTokens+projectDelta},
  root:{id:reentry.rootId,current:reentry.rootTokens,proposed:reentry.rootTokens+projectDelta},
  worker:{id:reentry.workerId,current:reentry.workerTokens,proposed:reentry.workerTokens+workerDelta}};
 const ownerExceptionHandoff=reentry.ownerExceptionHandoff??[];
 if(!Array.isArray(ownerExceptionHandoff)||ownerExceptionHandoff.length>100||
  new Set(ownerExceptionHandoff.map(entry=>entry.exception?.id)).size!==ownerExceptionHandoff.length||
  ownerExceptionHandoff.some(entry=>!entry.exception?.id||entry.exception.project_id!==snapshot.binding.projectId||
   entry.exception.owner_id!==reentry.rootId||entry.exception.origin_id!==reentry.rootId||
   entry.exception.status!=='owner_required'||!['resources','authority'].includes(entry.exception.reason)||
   entry.exception.resolution!==null||!entry.exception.detail||!entry.escalation?.decisionId||
   !entry.escalation.assignmentId||!entry.escalation.missionId||entry.escalation.command?.action!=='escalate'||
   entry.escalation.command.exceptionId!==entry.exception.id))
  throw Error('Exact historical owner escalation evidence required');
 const window=capacity.window;
 if(!window||window.kind!=='retained-wip-window-v1'||window.priorCutoffMs!==current.expiresAt||!hash(window.stateHash)||
  !integer(window.minimumSeconds)||window.minimumSeconds<1||window.minimumSeconds>=86400||window.durationSeconds!==86400||
  current.expiresAt-now>=window.minimumSeconds*1000)
  throw Error('Consolidated retained execution-window requirement changed');
 const base=nativePackageLifecycleBody(snapshot,capacity,failure,resources,now,window),{id:discarded,...body}=base;
 void discarded;
 const committed=Number(current.committedMicrousd),ceiling=Number(base.proposed.ceilingMicrousd);
 if(!integer(committed)||committed>ceiling)throw Error('Settled exposure differs');
 const proposal={...body,checkpointSha:wip.checkpointSha,shortages:['nativeTokens','executionAuthority','time'],
  monetarySemantics:'Maximum additional native exposure is the cumulative native ceiling less all settled charges. Parent and package monetary ceilings and protected reserves remain unchanged. Only the listed parent and delegated token allocations increase.',
  conservativeIncrementalMicrousd:String(ceiling-committed),
  uncertainties:[resources.reason,...(ownerExceptionHandoff.length?['The listed historical owner-level resource/authority escalations are returned to the original Director for evidence-bound disposition. They remain open until the normal resolution controls accept completed evidence. No exception is declared resolved by this approval.']:[]),'The existing protected assessment reserve is also retained as delegated worker headroom for separate final assessment contracts. Native assessment tokens, calls and spending limits are unchanged.','The original bounded plan uses the largest authenticated request reservation. Flexible calls share its remaining contingency; this is a planning estimate, not guaranteed completion.'],
  evidence:[{source:'authenticated-retained-wip-capacity',sourceStateHash:capacity.sourceStateHash,packageId:capacity.packageId,resources,checkpoint,
   plan:prior,pricing:capacity.pricing,protectedReserves:capacity.reserves,window,parentAmendment,currentDelegated:capacity.current,
   ...(ownerExceptionHandoff.length?{ownerExceptionHandoff}: {})}]};
 return {...proposal,id:createHash('sha256').update(canonical(proposal)).digest('hex')};
}
