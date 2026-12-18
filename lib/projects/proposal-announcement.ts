/**
 * A live owner proposal is announced once in the project's own conversation.
 *
 * A proposal that is only stored is invisible: the approval dialog appears when the owner opens the
 * project's conversation, and nothing else in the product tells them that a decision is waiting there.
 * The announcement is the project's ordinary published update, so the conversation shows new activity.
 */
import type {LifecycleLive} from './lifecycle-owner-types';
import {LifecycleImpediment,databaseMessage} from './delivery-impediments';

export const PROPOSAL_ANNOUNCED_EVENT='lifecycle_owner_approval_announced';

type Failure={message?:string}|null;
type Filter={eq:(column:string,value:string)=>Filter;limit:(count:number)=>PromiseLike<{data:unknown[]|null;error:Failure}>};
export type AnnouncementDb={
 from:(table:string)=>{select:(columns:string)=>Filter;insert:(row:Record<string,unknown>)=>PromiseLike<{error:Failure}>};
 rpc:(name:string,args:Record<string,unknown>)=>PromiseLike<{error:Failure}>;
};
type Terms={authorization?:unknown;maximumAuthorizedExposureMicrousd?:unknown;expectedCostMicrousd?:unknown;expiresAt?:unknown};

const dollars=(value:unknown)=>typeof value==='string'&&/^\d+$/.test(value)?'$'+(BigInt(value)/1000000n).toString()+'.'+value.padStart(6,'0').slice(-6):null;
const moment=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)
 ?new Date(value).toLocaleString('en-US',{timeZone:'UTC',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+' UTC':null;

/**
 * The text handed to project_publish: a first paragraph and a "Required:" action. Both stay plain
 * (no identifiers, no machine timestamps) so the conversation shows them as written.
 */
export function proposalAnnouncement(terms:Terms):string{
 const delivery=terms.authorization==='delivery-authorization-v1';
 const maximum=delivery?dollars(terms.maximumAuthorizedExposureMicrousd):null,expected=delivery?dollars(terms.expectedCostMicrousd):null,until=moment(terms.expiresAt);
 return 'Developer Orchestrator needs your approval before it can continue this project. Saved work and existing charges are preserved.\n\n'
  +'Required: Review the development approval in this conversation, then approve or reject it.'
  +(delivery?' One approval covers the remaining work through implementation and repair, independent review, preview acceptance, release and live verification.':'')
  +(maximum?' Maximum '+maximum+(expected?', expected '+expected:'')+'; only actual usage is charged.':'')
  +(until?' The request is valid until '+until+'.':'');
}

// Proposals this server instance already knows to be announced; the recorded event is the durable answer.
const announced=new Set<string>();

/** Whether the live state holds a proposal the owner can decide and this instance has not yet seen announced. */
export function awaitsAnnouncement(live:Pick<LifecycleLive,'state'|'stale'|'proposal'>):boolean{
 return live.state==='pending'&&!live.stale&&Boolean(live.proposal)&&!announced.has(live.proposal!.id);
}

/** Publishes the live proposal of a task in its project's conversation unless that was already done. Returns whether this call published it. */
export async function announceLiveProposal(db:AnnouncementDb,live:Pick<LifecycleLive,'state'|'stale'|'proposal'|'projectId'|'taskId'>):Promise<boolean>{
 if(!awaitsAnnouncement(live))return false;
 const offer=live.proposal!;
 const prior=await db.from('project_events').select('id').eq('project_id',live.projectId).eq('event',PROPOSAL_ANNOUNCED_EVENT).eq('data->>proposalId',offer.id).limit(1);
 if(prior.error)throw new LifecycleImpediment('announcement_unavailable',{message:databaseMessage(prior.error).slice(0,300)});
 if(prior.data?.length){announced.add(offer.id);return false;}
 const published=await db.rpc('project_publish',{p_id:live.projectId,p_text:proposalAnnouncement(offer.proposal as Terms)});
 if(published.error)throw new LifecycleImpediment('announcement_failed',{message:databaseMessage(published.error).slice(0,300)});
 const recorded=await db.from('project_events').insert({project_id:live.projectId,event:PROPOSAL_ANNOUNCED_EVENT,data:{taskId:live.taskId,proposalId:offer.id}});
 if(recorded.error)throw new LifecycleImpediment('announcement_unrecorded',{message:databaseMessage(recorded.error).slice(0,300)});
 announced.add(offer.id);
 return true;
}
