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
import {LifecycleImpediment,STANDING_RELEASE_UNQUALIFIED,databaseMessage} from './delivery-impediments';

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
 * The standing authorization that covers a saved project, or null: an unrevoked authorization of the owner whose
 * binding holds the project's actor and conversation (project_standing_authorization).
 */
export async function projectStandingAuthorization(db:StandingDb,projectId:string):Promise<string|null>{
 const standing=await db.rpc('project_standing_authorization',{p_project:projectId});
 if(standing.error)throw new LifecycleImpediment('standing_authorization_unavailable',{message:databaseMessage(standing.error).slice(0,300)});
 return typeof standing.data==='string'&&UUID.test(standing.data)?standing.data:null;
}

/**
 * The standing authorization under which the server itself makes a project's first decisions, or null.
 *
 * For a covered organization project the database gives the organization's financial authority before the
 * scheduler would wait, binds it again to a changed objective, and approves the saved scope in the transaction
 * that saves it, each through the owner's own decision function. Nothing about these decisions is put to the
 * owner. A provider trial keeps its own controls, and any other project is decided by its owner, as before.
 */
export async function standingDecidesProject(db:StandingDb,project:{id:string;organization_version?:number|null}):Promise<string|null>{
 if(project.organization_version!==1||!UUID.test(project.id))return null;
 const provider=await db.rpc('project_provider_mode',{p_project:project.id});
 if(provider.error)throw new LifecycleImpediment('standing_authorization_unavailable',{message:databaseMessage(provider.error).slice(0,300)});
 if(provider.data!==false)return null;
 return projectStandingAuthorization(db,project.id);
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
 if(!release)throw new LifecycleImpediment(STANDING_RELEASE_UNQUALIFIED,{proposalId:offer.id});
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

export type StandingRound={projectId:string;kind?:string;managerId?:string|null;round:number;standingAuthorizationId:string};
/** A stop that needs the server's own measurement before the database lifts it. */
export type StandingMeasurement={projectId:string;managerId:string;assignmentId:string};
/**
 * Measures, with the assembler a management session uses and without a model call, the evidence the manager's
 * failed session would have now. Resolves to its size and limit; rejects when it does not fit.
 */
export type StandingMeasure=(request:StandingMeasurement)=>Promise<{chars:number;inputLimit:number}>;
/** What this server measured of a start that did not fit its limits. Without anything to measure only its build stands for the attempt. */
export type StandingStart={server?:unknown;objective?:string;evidence?:Record<string,unknown>};
/** The files the failed step runs on that differ between two releases; empty when none does. Rejects when that cannot be told. */
export type StandingChanges=(from:string,to:string)=>Promise<string[]>;
/** Composes and measures the stopped start of a project in this phase, without a model call. Rejects when that is not possible now. */
export type StandingStartMeasure=(request:{projectId:string;phase:string})=>Promise<StandingStart>;
type Report=(message:string,detail:Record<string,unknown>)=>void;
const reasonOf=(error:unknown)=>(error instanceof Error?error.message:'Unknown failure').slice(0,200);

/**
 * Asks the database to lift a stop of a start that did not fit. The database measures its own part, records the
 * measurement when the start is held, and tries the same measurement only once. The build is part of it, so a new
 * build is tried again. A measurement that could not be made is not sent: the database asks again.
 */
async function resumeStart(db:StandingDb,asked:Record<string,unknown>,measure:StandingStartMeasure,build:string|undefined,report:Report):Promise<StandingRound|null>{
 const request={projectId:String(asked.projectId),phase:String(asked.phase)};
 if(!UUID.test(request.projectId))return null;
 if(!/^[0-9a-f]{40}$/.test(build??'')){report('Standing start retry needs the commit of this build',{project:request.projectId});return null;}
 let start:StandingStart;
 try{start=await measure(request);}
 catch(error){report('Standing start measurement unavailable',{project:request.projectId,phase:request.phase,reason:reasonOf(error)});return null;}
 const answer=await db.rpc('project_standing_resume',{p_project:request.projectId,p_evidence:{...start,phase:request.phase,build}});
 if(answer.error){report('Standing start retry refused',{project:request.projectId,reason:databaseMessage(answer.error).slice(0,200)});return null;}
 const round=answer.data as (StandingRound&{resumed?:unknown;held?:unknown;reason?:unknown})|null;
 if(round?.resumed===true)return round;
 if(round?.held===true)report('Standing start retry held',{project:request.projectId,phase:request.phase,reason:String(round.reason).slice(0,200)});
 return null;
}

/**
 * A covered project that a named stop blocked returns to running by itself. The database alone decides which
 * projects, for which stops and when (project_standing_resume_due: coverage, the stop that blocked the project
 * and the delay of each round); this is its one call per scheduler pass. An unreadable answer is an error, not a
 * guess.
 *
 * Two stops are deterministic, and the database asks for a measurement first (`attest`). For a management session
 * whose evidence did not fit its input limit only a measurement that fits is passed back; when it does not fit, or
 * cannot be measured, nothing is changed. For a phase start that did not fit its limits see `resumeStart`. The writer of
 * a plan that did not fit goes on without a measurement: the mission worker measures its saved draft.
 *
 * A stop that came back unchanged after its one round is held (`repeated`). It gets one more round for each release that
 * changed the failed step; this server names the files.
 */
export async function resumeStandingProjects(db:StandingDb,measure?:StandingMeasure,report:Report=()=>{},
 start?:StandingStartMeasure,build=process.env.VERCEL_GIT_COMMIT_SHA,changes?:StandingChanges):Promise<StandingRound[]>{
 const answer=await db.rpc('project_standing_resume_due',{p_release:build??null});
 if(answer.error)throw Error('Standing management retry unavailable: '+databaseMessage(answer.error).slice(0,300));
 const due=answer.data as {resumed?:unknown;attest?:unknown;repeated?:unknown}|null;
 if(!Array.isArray(due?.resumed))throw Error('Standing management retry returned no result');
 const rounds=[...due.resumed as StandingRound[]];
 // A held stop goes on once when the running release changed files of the failed step.
 const corrected=async(held:Record<string,unknown>|null,measured:Record<string,unknown>={})=>{
  const from=String(held?.release),projectId=String(held?.projectId);
  if(!changes||!build||from===build||!/^[0-9a-f]{40}$/.test(from)||!UUID.test(projectId))return;
  try{
   const files=await changes(from,build);
   if(!files.length)return;
   const again=await db.rpc('project_standing_resume',{p_project:projectId,p_evidence:{...measured,changed:{from,to:build,files:files.slice(0,40)}}});
   if(again.error)throw Error(databaseMessage(again.error));
   const round=again.data as (StandingRound&{resumed?:unknown})|null;
   if(round?.resumed===true)rounds.push(round);
  }catch(error){report('Standing retry after a correction unavailable',{project:projectId,reason:reasonOf(error)});}
 };
 for(const held of Array.isArray(due.repeated)?due.repeated as Array<Record<string,unknown>|null>:[])await corrected(held);
 if(!Array.isArray(due.attest))return rounds;
 for(const asked of due.attest as Array<Record<string,unknown>|null>){
  if(asked?.kind==='start_capacity'){
   const round=start?await resumeStart(db,asked,start,build,report):null;
   if(round)rounds.push(round);
   continue;
  }
  if(!measure)continue;
  const request={projectId:String(asked?.projectId),managerId:String(asked?.managerId),assignmentId:String(asked?.assignmentId)};
  if(!UUID.test(request.projectId)||!UUID.test(request.managerId)||!UUID.test(request.assignmentId))continue;
  let fit:{chars:number;inputLimit:number};
  try{fit=await measure(request);}
  catch(error){report('Standing evidence measurement does not fit',{project:request.projectId,manager:request.managerId,reason:reasonOf(error)});continue;}
  if(!Number.isSafeInteger(fit?.chars)||!Number.isSafeInteger(fit?.inputLimit)||fit.chars<1||fit.chars>fit.inputLimit)continue;
  const measured={assignmentId:request.assignmentId,chars:fit.chars,inputLimit:fit.inputLimit,...(build?{release:build}:{})};
  const started=await db.rpc('project_standing_resume',{p_project:request.projectId,p_evidence:measured});
  if(started.error){report('Standing evidence retry refused',{project:request.projectId,reason:databaseMessage(started.error).slice(0,200)});continue;}
  const round=started.data as (StandingRound&{resumed?:unknown;repeated?:unknown})|null;
  if(round?.resumed===true)rounds.push(round);
  else if(round?.repeated===true)await corrected(round as unknown as Record<string,unknown>,measured);
 }
 return rounds;
}
