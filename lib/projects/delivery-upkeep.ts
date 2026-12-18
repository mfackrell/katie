import type {LifecycleLive} from './lifecycle-owner-types';

const COMMIT=/^[a-f0-9]{40}$/;

/**
 * What the upkeep owes a blocked task, read from the database's own view of its authority (pure).
 * `release` is the commit this server runs, when it is known.
 */
export function deliveryUpkeepAction(live:LifecycleLive,release:string|null=null):'continue'|'propose'|'wait'|{impediment:string}{
 const step=live.continuation;
 if(step?.eligible===true)return 'continue';
 // A stop without progress is final for the release that produced it. When this server runs another
 // release, the database is asked for the plan's next run under the same owner decision. It decides:
 // a refusal that needs the owner becomes a proposal, like any other.
 if(step?.reason==='no_progress_on_release'&&typeof release==='string'&&COMMIT.test(release)&&
  typeof step.previousReleaseSha==='string'&&COMMIT.test(step.previousReleaseSha)&&release!==step.previousReleaseSha)return 'continue';
 // Exactly one live proposal already awaits the owner; a stale one can no longer be approved and is replaced.
 if(live.state==='pending')return live.stale?'propose':'wait';
 // Authorized and not yet granted: the dispatcher owns it.
 if(live.state==='authorized'&&live.capacity?.consumed===false)return 'wait';
 if(!step||step.ownerDecisionRequired===true)return 'propose';
 if(step.reason==='calls_unsettled'||step.reason==='receipt_missing')return {impediment:step.reason};
 if(step.reason==='authority_current')return live.capacity?.guaranteed===true||live.capacity?.retryable===true?'wait':'propose';
 return 'wait';
}
