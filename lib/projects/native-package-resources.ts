import {createHash} from 'node:crypto';
import type {LifecycleSnapshot,LifecycleProposal} from './lifecycle-owner-types';
import {canonical} from './contract';

type Row=Record<string,unknown>;
export type RetainedCapacityWindow={kind:'retained-wip-window-v1';priorWindowId:string;priorDecisionId:string;priorReleaseSha:string;priorCutoff:string;priorCutoffMs:number;financialEventId:string;minimumSeconds:number;durationSeconds:86400;stateHash:string};
export type NativePackageCapacity={
 window?:RetainedCapacityWindow;
 packageId:string;taskId:string;approvalId:string;accountId:string;failedRunId:string;
 developmentContractHash:string;packageContractHash:string;scopeHash:string;sourceStateHash:string;
 usage:{nativeTokens:number;smartTokens:number;calls:number};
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
  expiresAt:retainedWindow?now+3600000:Math.min(now+3600000,current.expiresAt)};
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
