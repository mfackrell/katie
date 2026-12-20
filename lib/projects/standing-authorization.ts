/**
 * An owner's standing authorization commits a live delivery plan without waiting for a click.
 *
 * The decision is the database's: developer_standing_decide refuses unless a standing authorization covers the
 * project, and then calls the same decision function as the owner's own approval. This module finds out whether
 * such an authorization exists and repeats, before asking, the checks the server makes when the owner approves:
 * the authenticated ledger state and checkpoint are the ones the proposal was built from, and the deployed
 * release is the qualified one. Usage is metered and recorded as before; nothing here grants anything itself.
 */
import type {LifecycleLive} from './lifecycle-owner-types';
import {LifecycleImpediment,databaseMessage} from './delivery-impediments';

export const STANDING_APPLIED_EVENT='lifecycle_standing_authorization_applied';
/** The proposal no longer matches the authenticated state: it has to be rebuilt, not retried. */
export const STANDING_STALE='standing_proposal_stale';

type Failure={message?:string}|null;
export type StandingDb={rpc:(name:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:Failure}>};
export type StandingEvidence={ownerId:string;snapshotHash:string;checkpointDigest:string};
export type StandingChecks={
 /** The authenticated current state of the task: its owner, its ledger state and the digest of its latest checkpoint. */
 evidence:(taskId:string)=>Promise<StandingEvidence>;
 /** Digest of a stored checkpoint, computed the same way as `evidence().checkpointDigest`. */
 digest:(checkpoint:unknown)=>string;
 /** The qualified release this server runs, or null. */
 release:()=>Promise<string|null>;
};
export type StandingRebuild={
 /** Builds the proposal for the current state of the task again; the id of the proposal that is live afterwards, or null when none could be prepared. */
 rebuild:(taskId:string)=>Promise<string|null>;
};
type Live=Pick<LifecycleLive,'state'|'stale'|'proposal'|'projectId'|'taskId'>;

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REBUILD=/^DELIVERY_PROPOSAL_(STALE|EXPIRED|SUPERSEDED)\b/;

/** Whether the live state holds a proposal that can be decided now. */
export function awaitsDecision(live:Pick<LifecycleLive,'state'|'stale'|'proposal'>):boolean{
 return live.state==='pending'&&!live.stale&&Boolean(live.proposal);
}

/** The standing authorization that covers this project of this owner, or null. */
export async function standingAuthorization(db:StandingDb,owner:string,projectId:string):Promise<string|null>{
 const standing=await db.rpc('developer_standing_authorization',{p_owner:owner,p_project:projectId});
 if(standing.error)throw new LifecycleImpediment('standing_authorization_unavailable',{message:databaseMessage(standing.error).slice(0,300)});
 return typeof standing.data==='string'&&UUID.test(standing.data)?standing.data:null;
}

/**
 * Commits the live proposal on the owner's standing authorization.
 *
 * Returns 'none' when there is nothing to decide or no standing authorization covers the project (the proposal
 * then waits for the owner, as before), 'approved' when the plan is committed, and 'rejected' when the owner had
 * already refused these terms. Every refusal is a typed impediment; nothing is granted on a doubt.
 */
export async function decideOnStandingAuthorization(db:StandingDb,checks:StandingChecks,owner:string,live:Live):Promise<'none'|'approved'|'rejected'>{
 if(!awaitsDecision(live))return 'none';
 const offer=live.proposal!;
 if(offer.owner_id!==owner||offer.task_id!==live.taskId)return 'none';
 if(!await standingAuthorization(db,owner,live.projectId))return 'none';
 const evidence=await checks.evidence(live.taskId);
 if(evidence.ownerId!==owner||evidence.snapshotHash!==offer.snapshot_hash||evidence.checkpointDigest!==checks.digest(offer.checkpoint))
  throw new LifecycleImpediment(STANDING_STALE,{proposalId:offer.id});
 const release=await checks.release();
 if(!release)throw new LifecycleImpediment('standing_release_unqualified',{proposalId:offer.id});
 const decided=await db.rpc('developer_standing_decide',{p_task:live.taskId,p_proposal:offer.id,p_release:release});
 const state=(decided.data as {state?:unknown}|null)?.state;
 if(decided.error||(state!=='approved'&&state!=='rejected')){
  const message=databaseMessage(decided.error).slice(0,300);
  // The database derives the terms again from the ledgers: a proposal it calls stale, expired or superseded has to be rebuilt.
  if(REBUILD.test(message))throw new LifecycleImpediment(STANDING_STALE,{proposalId:offer.id,message});
  throw new LifecycleImpediment('standing_decision_refused',{proposalId:offer.id,message});
 }
 return state;
}

/**
 * What the upkeep does for a covered project: the live plan is committed, and a proposal that no longer matches
 * the authenticated state is rebuilt so that the next pass decides the new one ('rebuilt').
 *
 * A rebuild that yields the very proposal that was just refused cannot converge by itself; it is a typed
 * impediment (recorded and retried with a growing delay) instead of a silent question every minute.
 */
export async function commitOnStandingAuthorization(db:StandingDb,checks:StandingChecks&StandingRebuild,owner:string,live:Live):Promise<'none'|'approved'|'rejected'|'rebuilt'>{
 try{return await decideOnStandingAuthorization(db,checks,owner,live);}
 catch(error){
  if(!(error instanceof LifecycleImpediment)||error.reason!==STANDING_STALE)throw error;
  const rebuilt=await checks.rebuild(live.taskId);
  if(rebuilt!==null&&rebuilt===live.proposal?.id)
   throw new LifecycleImpediment('standing_rebuild_unchanged',{proposalId:rebuilt,message:String(error.detail?.message??'')});
  return 'rebuilt';
 }
}

export type StandingRound={projectId:string;managerId:string;round:number;standingAuthorizationId:string};
/**
 * A covered project that a failed management session blocked returns to running by itself. The database alone
 * decides which projects and when (project_standing_resume_due: coverage, the state that blocked the project and
 * the delay of each round); this is its one call per scheduler pass. An unreadable answer is an error, not a guess.
 */
export async function resumeStandingProjects(db:StandingDb):Promise<StandingRound[]>{
 const answer=await db.rpc('project_standing_resume_due',{});
 if(answer.error)throw Error('Standing management retry unavailable: '+databaseMessage(answer.error).slice(0,300));
 const resumed=(answer.data as {resumed?:unknown}|null)?.resumed;
 if(!Array.isArray(resumed))throw Error('Standing management retry returned no result');
 return resumed as StandingRound[];
}
