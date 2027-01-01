import deliveryPolicy from '@/config/delivery-policy.json';
import {deliveryPolicyDigest} from '../../scripts/benchmark/delivery-plan.mjs';
import {creditStopCode,SPENDING_STOP} from '../../scripts/benchmark/native-run-policy.mjs';
import type {LifecycleLive} from './lifecycle-owner-types';

const COMMIT=/^[a-f0-9]{40}$/;
// What a task holds once its first run was attempted, submitted or reported. The database's own baseline decides;
// these only keep a task that started a run away from first-run handling before anything is read.
const RUN_MARKERS=['receipt','runId','runUrl','issueNumber','issueUrl','prNumber','prUrl','dispatchStartedAt',
 'developerDispatchSince','developerReleaseSha','developerDispatchRunPending','ungrantedStop','dispatchFailure'];

/** Whether a task's saved state shows that it never started a run (pure). */
export function firstRunCandidate(external:unknown):boolean{
 if(!external||typeof external!=='object'||Array.isArray(external))return false;
 const saved=external as Record<string,unknown>;
 if('attempted' in saved&&saved.attempted!==false)return false;
 return RUN_MARKERS.every(key=>!(key in saved));
}

const record=(external:unknown):Record<string,unknown>|null=>external&&typeof external==='object'&&!Array.isArray(external)?external as Record<string,unknown>:null;

/** Whether a task's saved state names an approval whose dispatch claim has not been made (pure). */
export function awaitsDispatchClaim(external:unknown):boolean{
 const saved=record(external);
 return Boolean(saved)&&typeof saved!.developerApprovalId==='string'&&saved!.developerApprovalId!==''&&!saved!.developerDispatchSince;
}

/** When the dispatch a task's saved state names was claimed, in milliseconds; null while no claim is saved (pure). */
export function dispatchClaimedAt(external:unknown):number|null{
 const saved=record(external);
 if(!saved||typeof saved.developerApprovalId!=='string'||typeof saved.developerDispatchSince!=='string')return null;
 const at=Date.parse(saved.developerDispatchSince);
 return Number.isFinite(at)?at:null;
}

/** The approval whose dispatch a task's saved state shows as claimed; null while no claim is saved (pure). */
export function claimedDispatchApproval(external:unknown):string|null{
 const saved=record(external);
 return saved&&typeof saved.developerApprovalId==='string'&&saved.developerApprovalId!==''&&typeof saved.developerDispatchSince==='string'?saved.developerApprovalId:null;
}

/** The provider's code when the latest run of a task stopped because the provider's account cannot pay; otherwise null (pure). */
export function creditStop(external:unknown):string|null{
 return creditStopCode(record(record(record(external)?.receipt)?.stopDetail)?.detail);
}

/** Whether the latest run of a task stopped because the spending ceiling of its project refused a request (pure). */
export function spendingStop(external:unknown):boolean{
 return record(record(record(external)?.receipt)?.stopDetail)?.detail===SPENDING_STOP;
}

/** Whether a delivery plan was sized by another policy than the one this server runs (pure). A plan that names none is not judged. */
export function sizedByAnotherPolicy(plan:unknown):boolean{
 const named=record(plan)?.policyDigest;
 return typeof named==='string'&&named!==deliveryPolicyDigest(deliveryPolicy);
}

/**
 * What the upkeep owes a blocked task, read from the database's own view of its authority (pure).
 * `release` is the commit this server runs, when it is known. `claimedApprovalId` is the approval whose dispatch the
 * saved state of a blocked task shows as claimed, when there is one.
 */
export function deliveryUpkeepAction(live:LifecycleLive,release:string|null=null,claimedApprovalId:string|null=null):'continue'|'propose'|'wait'|{impediment:string}{
 const step=live.continuation;
 if(step?.eligible===true)return 'continue';
 // A stop without progress is final for the release that produced it. When this server runs another
 // release, the database is asked for the plan's next run under the same owner decision. It decides:
 // a refusal that needs the owner becomes a proposal, like any other.
 if(step?.reason==='no_progress_on_release'&&typeof release==='string'&&COMMIT.test(release)&&
  typeof step.previousReleaseSha==='string'&&COMMIT.test(step.previousReleaseSha)&&release!==step.previousReleaseSha)return 'continue';
 // Exactly one live proposal already awaits the owner; a stale one can no longer be approved and is replaced.
 if(live.state==='pending')return live.stale?'propose':'wait';
 // Authorized and not yet granted: the dispatcher owns it. An approval is dispatched once; when that dispatch was
 // claimed and the task is blocked, nothing can be sent for the approval again. A decision the database asks for is
 // then proposed now and not when the window of that approval ends.
 const dispatched=claimedApprovalId!==null&&claimedApprovalId===live.capacity?.approvalId;
 if(live.state==='authorized'&&live.capacity?.consumed===false&&!(dispatched&&step?.ownerDecisionRequired===true))return 'wait';
 if(!step||step.ownerDecisionRequired===true)return 'propose';
 if(step.reason==='calls_unsettled'||step.reason==='receipt_missing')return {impediment:step.reason};
 if(step.reason==='authority_current')return live.capacity?.guaranteed===true||live.capacity?.retryable===true?'wait':'propose';
 return 'wait';
}
