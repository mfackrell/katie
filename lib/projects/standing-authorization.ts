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
type Live=Pick<LifecycleLive,'state'|'stale'|'proposal'|'projectId'|'taskId'>;

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
 if(decided.error||(state!=='approved'&&state!=='rejected'))
  throw new LifecycleImpediment('standing_decision_refused',{proposalId:offer.id,message:databaseMessage(decided.error).slice(0,300)});
 return state;
}
