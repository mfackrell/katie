// Exact deployed predecessor from 2c501ecfee14a693a59193f031a29513f1771ffc.
// Import paths alone use repository aliases so the native regression can execute it.
import {createHash} from 'node:crypto';
import type {LifecycleSnapshot,LifecycleProposal} from '@/lib/projects/lifecycle-owner-types';
import {canonical} from '@/lib/projects/contract';

type Row=Record<string,unknown>;
export type NativePackageCapacity={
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
  ||resources.developmentTokens>capacity.bounds.maxDevelopmentTokens||resources.developmentCalls<capacity.current.nativeCalls||resources.developmentCalls<=capacity.usage.calls||resources.developmentCalls>10000
  ||resources.packageTokens<capacity.current.packageTokens||resources.packageTokens<resources.developmentTokens+capacity.reserves.completionTokens||resources.packageTokens>capacity.bounds.maxPackageTokens
  ||typeof resources.reason!=='string'||resources.reason.trim().length<1||resources.reason.length>2000)
  throw Error('Native capacity correction must fit current delegated bounds and the measured request with protected reserves');
 return command as Row&{resources:NativePackageRepairResources};
}

export function nativePackageLifecycleProposal(snapshot:LifecycleSnapshot,capacity:NativePackageCapacity,checkpoint:NativePackageFailureCheckpoint,resources:NativePackageRepairResources,now=Date.now()):Omit<LifecycleProposal,'checkpointSha'>&{checkpointSha:null}{
 if(snapshot.authorityKind!=='ordinary-developer'||snapshot.binding.taskId!==capacity.taskId||snapshot.accountId!==capacity.accountId
  ||snapshot.approvalId!==capacity.approvalId||snapshot.binding.scopeHash!==capacity.scopeHash||snapshot.revoked||snapshot.frozen
  ||checkpoint.taskId!==snapshot.binding.taskId||checkpoint.projectId!==snapshot.binding.projectId||checkpoint.accountId!==snapshot.accountId||checkpoint.approvalId!==snapshot.approvalId)
  throw Error('Current native package lifecycle authority changed');
 nativePackageRepairCommand(capacity,checkpoint,[{action:'repair_package',packageId:capacity.packageId,resources}]);
 const current=snapshot.position;
 const completionTokens=Math.max(current.completionTokens,capacity.reserves.completionTokens),assessmentTokens=Math.max(current.assessmentTokens,capacity.reserves.assessmentTokens);
 const developmentTokens=resources.developmentTokens+completionTokens,developmentCalls=resources.developmentCalls+current.completionCalls;
 const cumulativeTokens=developmentTokens+assessmentTokens;
 if(developmentTokens<current.developmentTokens||developmentCalls<current.developmentCalls||!integer(current.expiresAt)||current.expiresAt<=now
  ||cumulativeTokens<current.cumulativeTokens||!hash(snapshot.snapshotHash)||!snapshot.scope||!snapshot.acceptance||!integer(current.assessmentCalls))throw Error('Native package proposal cannot reduce protected authority or extend an expired window');
 const rate=capacity.pricing?.rateMicrousdPerToken,ceiling=Math.max(Number(current.ceilingMicrousd),Math.ceil(cumulativeTokens*rate));
 if(!Number.isFinite(rate)||rate<=0||!Number.isSafeInteger(ceiling)||ceiling>capacity.pricing.maxCeilingMicrousd)
  throw Error('Native package proposal exceeds its verified existing monetary envelope');
 const proposal={version:'lifecycle-owner-proposal-v1' as const,kind:'proposal_not_authorization' as const,
  binding:snapshot.binding,snapshotHash:snapshot.snapshotHash,checkpointSha:null,
  scope:snapshot.scope,acceptance:snapshot.acceptance,currentPhase:'implementation',completed:[],remaining:['implementation','initial_review','repair','verification','final_review','do_completion','assessment','browser_delivery'],current,
  proposed:{cumulativeTokens,developmentTokens,developmentCalls,completionTokens,completionCalls:current.completionCalls,assessmentTokens,assessmentCalls:current.assessmentCalls,ceilingMicrousd:String(ceiling),expiresAt:current.expiresAt,durationSeconds:null,windowStartsAt:'unchanged' as const},
  additions:{tokens:cumulativeTokens-current.cumulativeTokens,nativeCalls:developmentCalls-current.developmentCalls,developmentTokens:developmentTokens-current.developmentTokens,completionCalls:0,assessmentCalls:0,assessmentTokens:assessmentTokens-current.assessmentTokens},
  monetarySemantics:'Verified conservative pricing bounds this cumulative task allocation within the unchanged existing package and project monetary ceilings.',
  estimatedIncrementalMicrousd:null,conservativeIncrementalMicrousd:null,shortages:['nativeTokens','executionAuthority'],
  uncertainties:['The measured denied request is a lower bound, not a completion estimate.',resources.reason],
  evidence:[{source:'authenticated-native-package-capacity',packageId:capacity.packageId,sourceStateHash:capacity.sourceStateHash,resources,checkpoint}],guaranteedCompletion:false as const,
  expiresAt:Math.min(now+3600000,current.expiresAt)};
 return {...proposal,id:createHash('sha256').update(canonical(proposal)).digest('hex')};
}
