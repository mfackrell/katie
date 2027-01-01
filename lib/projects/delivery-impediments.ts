import {createHash} from 'node:crypto';
import {getSupabaseAdminClient} from '@/lib/data/supabase/admin';
import {digest} from '@/lib/projects/contract';
import deliveryPolicy from '@/config/delivery-policy.json';
import {unsolvedProblem} from '../../scripts/benchmark/native-run-policy.mjs';
import type {DeliveryCapacity} from '@/lib/projects/lifecycle-owner-types';

// Typed, deduplicated records of why a native development task is not moving:
// an owner proposal or a continuation that could not be produced (impediment),
// or a live approval the dispatcher did not dispatch (refusal). Each is one
// append-only project event plus the task's status prose. Nothing here grants,
// changes or consumes authority, and none of it is part of the stable snapshot
// the owner terms are bound to.

export const LIFECYCLE_IMPEDIMENT_EVENT='lifecycle_proposal_impediment';
export const DISPATCH_REFUSAL_EVENT='developer_native_dispatch_refused';
export const DISPATCH_LOST_EVENT='developer_native_dispatch_lost';
export const DISPATCH_PAUSE_EVENT='developer_native_dispatch_paused';
export const DISPATCH_FAILURE_EVENT='developer_native_dispatch_failed';
export const CONDITION_CHANGE_EVENT='developer_native_condition_changed';

export type ImpedimentDetail=Record<string,unknown>|null;

/** A typed reason why an owner proposal or a continuation could not be produced. */
export class LifecycleImpediment extends Error{
 reason:string;
 detail:ImpedimentDetail;
 constructor(reason:string,detail:ImpedimentDetail=null){
  super('LIFECYCLE_IMPEDED: '+reason);
  this.name='LifecycleImpediment';this.reason=reason;this.detail=detail;
 }
}

const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const brief=(value:unknown,limit:number)=>{const text=typeof value==='string'?value:JSON.stringify(value)??'';return text.length>limit?text.slice(0,limit-1)+'…':text;};

/** PostgREST returns a raised database error as a JSON body; the raised text is its `message`. */
export function databaseMessage(error:{message?:string}|null|undefined):string{
 const raw=typeof error?.message==='string'?error.message:'';
 try{const body:unknown=JSON.parse(raw);if(isRecord(body)&&typeof body.message==='string')return body.message;}catch{/* not a JSON body: the text itself is the message */}
 return raw;
}

/** The code PostgREST names a refusal by in the same JSON body (the database's own code, or one of its own); '' when there is none. */
export function databaseCode(error:{message?:string}|null|undefined):string{
 const raw=typeof error?.message==='string'?error.message:'';
 try{const body:unknown=JSON.parse(raw);if(isRecord(body)&&typeof body.code==='string')return body.code;}catch{/* not a JSON body: no code */}
 return '';
}

/** Splits `DELIVERY_SOMETHING: {json}` (or `DELIVERY_SOMETHING: text`, or the bare code) raised by the delivery functions. */
export function deliveryRefusal(message:string):{code:string;detail:ImpedimentDetail}|null{
 const match=/^(DELIVERY_[A-Z_]+)(?::\s*([\s\S]*))?$/.exec(message.trim());
 if(!match)return null;
 const text=(match[2]??'').trim();
 if(!text)return {code:match[1],detail:null};
 try{const parsed:unknown=JSON.parse(text);if(isRecord(parsed))return {code:match[1],detail:parsed};}catch{/* plain text detail */}
 return {code:match[1],detail:{message:brief(text,400)}};
}

/** Typed reason for a failure while an owner proposal is built; `stage` names the step that failed with an untyped error. */
export function impedimentOf(error:unknown,stage:string):LifecycleImpediment{
 if(error instanceof LifecycleImpediment)return error;
 const named=error as {name?:unknown;reason?:unknown;detail?:unknown;message?:unknown}|null;
 if(named&&named.name==='LifecycleImpediment'&&typeof named.reason==='string')return new LifecycleImpediment(named.reason,isRecord(named.detail)?named.detail:null);
 // The estimator refuses with its own typed reason.
 if(named&&named.name==='DeliveryPlanError'&&typeof named.reason==='string')return new LifecycleImpediment('plan_'+named.reason,isRecord(named.detail)?named.detail:null);
 const message=typeof named?.message==='string'?named.message:String(error);
 const offer=/^DELIVERY_OFFER_REFUSED: ([a-z_]+)(?::(.*))?$/.exec(message);
 if(offer)return new LifecycleImpediment('offer_'+offer[1],offer[2]?{paths:offer[2].split(',').slice(0,40)}:null);
 const unavailable=/^DELIVERY_PROPOSAL_UNAVAILABLE: ([a-z_]+)$/.exec(message);
 if(unavailable)return new LifecycleImpediment(unavailable[1]);
 if(message==='Authenticated checkpoint binding differs')return new LifecycleImpediment('checkpoint_binding_differs');
 return new LifecycleImpediment(stage,{message:brief(message,400)});
}

const OFFER_REASONS:Record<string,string>={
 DELIVERY_PLAN_INVALID:'plan_invalid',DELIVERY_TERMS_UNAVAILABLE:'terms_unavailable',DELIVERY_PROPOSAL_VALIDITY_INVALID:'proposal_validity_invalid',
 DELIVERY_PLAN_REQUIRED:'plan_required',DELIVERY_SNAPSHOT_STALE:'snapshot_changed_during_offer',
};

/** Typed reason for a refusal of the offer transaction. */
export function offerImpediment(message:string):LifecycleImpediment{
 const typed=deliveryRefusal(message);
 if(typed)return new LifecycleImpediment(OFFER_REASONS[typed.code]??'offer_refused',OFFER_REASONS[typed.code]?typed.detail:{code:typed.code,...(typed.detail??{})});
 if(message.startsWith('Proposal differs from authoritative snapshot'))return new LifecycleImpediment('offer_differs_from_snapshot');
 return new LifecycleImpediment('offer_failed',{message:brief(message,400)});
}

/** Typed reason for a refusal of the continuation transaction; `detail.cause` is the database's own reason. */
export function continuationImpediment(message:string):LifecycleImpediment{
 const typed=deliveryRefusal(message);
 if(typed?.code==='DELIVERY_CONTINUATION_REFUSED'){
  const {reason,...rest}=typed.detail??{};
  return new LifecycleImpediment('continuation_refused',{cause:typeof reason==='string'?reason:'unknown',...rest});
 }
 if(typed)return new LifecycleImpediment('continuation_refused',{cause:typed.code,...(typed.detail??{})});
 return new LifecycleImpediment('continuation_failed',{message:brief(message,400)});
}

/** Seconds to wait before the same impediment on an unchanged snapshot is tried again: doubles per attempt up to the policy maximum. */
export function retryDelaySeconds(attempt:number):number{
 const {proposalRetrySeconds,proposalRetryMaxSeconds}=deliveryPolicy.upkeep;
 const doubled=proposalRetrySeconds*2**Math.min(Math.max(Math.trunc(attempt)||1,1)-1,20);
 return Math.min(proposalRetryMaxSeconds,doubled);
}

/** Production does not run the head of main yet: found before a continuation, or before a plan is decided. */
export const RELEASE_UNQUALIFIED='release_unqualified',STANDING_RELEASE_UNQUALIFIED='standing_release_unqualified';
/** The latest granted run is over and what it left is not recorded yet: its diagnostics cannot be used and the note that they never will be is not due. */
export const RUN_EVIDENCE_PENDING='run_evidence_pending';
/** Whether a deployment ends this impediment (pure). project_delivery_step_owed knows the same names. */
export function endsWithDeployment(reason:string):boolean{return [RELEASE_UNQUALIFIED,STANDING_RELEASE_UNQUALIFIED].includes(reason);}

/**
 * Whether the task goes to its responsible manager now because trying the same step again gives the same answer
 * (pure). The estimator answers from saved state alone, only its prices are renewed by themselves; the owner refused
 * these terms; or the saved record of the run was refused, and was refused again after a delay. Everything else may
 * end by itself: the database keeps the task for the upkeep for a bounded time (project_delivery_step_owed). It does so
 * for every reason while the task holds no saved work, because another attempt then is the same step again.
 */
export function managerDecides(reason:string,detail:ImpedimentDetail,attempt:number):boolean{
 if(reason==='owner_rejected_these_terms')return true;
 if(reason.startsWith('plan_'))return reason!=='plan_prices_unavailable';
 return attempt>1&&(reason==='checkpoint_binding_differs'||/^NATIVE_[A-Z_]+/.test(typeof detail?.message==='string'?detail.message:''));
}

export type ImpedimentEvent={id:string;created_at:string;data:{taskId:string;reason:string;detail?:ImpedimentDetail;fingerprint?:string;snapshotHash?:string|null;attempt?:number;retryAfterSeconds?:number;handOver?:boolean}};
export type RefusalEvent={id:string;created_at:string;data:{taskId:string;approvalId:string;reason:string;detail?:unknown}};

// A stable row id makes a concurrent duplicate insert collide instead of recording the same fact twice.
function eventId(parts:unknown):string{
 const hex=createHash('sha256').update(JSON.stringify(parts)).digest('hex');
 return hex.slice(0,8)+'-'+hex.slice(8,12)+'-5'+hex.slice(13,16)+'-a'+hex.slice(17,20)+'-'+hex.slice(20,32);
}

/** Latest recorded impediment of a task, or null. Throws when the history cannot be read. */
export async function latestImpediment(projectId:string,taskId:string):Promise<ImpedimentEvent|null>{
 const rows=await getSupabaseAdminClient().from('project_events').select('id,data,created_at').eq('project_id',projectId).eq('event',LIFECYCLE_IMPEDIMENT_EVENT)
  .eq('data->>taskId',taskId).order('created_at',{ascending:false}).limit(1).returns<ImpedimentEvent>();
 if(rows.error)throw Error('Lifecycle impediment history unavailable');
 return rows.data?.[0]??null;
}

/** Latest recorded dispatch refusal of a task, or null. Throws when the history cannot be read. */
export async function latestDispatchRefusal(projectId:string,taskId:string):Promise<RefusalEvent|null>{
 const rows=await getSupabaseAdminClient().from('project_events').select('id,data,created_at').eq('project_id',projectId).eq('event',DISPATCH_REFUSAL_EVENT)
  .eq('data->>taskId',taskId).order('created_at',{ascending:false}).limit(1).returns<RefusalEvent>();
 if(rows.error)throw Error('Dispatch refusal history unavailable');
 return rows.data?.[0]??null;
}

/** True while the latest impediment still asks to wait: same snapshot and its retry delay has not passed. */
export function impedimentBacksOff(latest:ImpedimentEvent|null,snapshotHash:string|null,now=Date.now()):boolean{
 if(!latest||!snapshotHash||latest.data.snapshotHash!==snapshotHash)return false;
 const recorded=Date.parse(latest.created_at);
 return Number.isFinite(recorded)&&now-recorded<retryDelaySeconds(latest.data.attempt??1)*1000;
}

/** The saved position an approval starts its run from, as the approval records it. */
export type SavedPosition={kind?:string|null;checkpointSha?:string|null;completedSha?:string|null;treeSha?:string|null;phase?:string|null;version?:string|null;nextAction?:string|null};

/**
 * Whether two approvals start from the same saved position (pure). The commit a first run starts from and the clean
 * boundary a run leaves that changed nothing are one position. A position that is not recorded equals no other.
 */
export function samePosition(a:SavedPosition|null|undefined,b:SavedPosition|null|undefined):boolean{
 const key=(at:SavedPosition|null|undefined)=>{
  if(!at)return null;
  if(at.kind==='first-run-baseline')return at.checkpointSha?'start '+at.checkpointSha:null;
  if(!at.completedSha||!at.treeSha||!at.phase)return null;
  return at.phase==='implementation'&&at.version==='2'?'start '+at.completedSha:[at.completedSha,at.treeSha,at.phase,at.nextAction??''].join(' ');
 };
 const left=key(a);
 return left!==null&&left===key(b);
}

/** Whether a run that started from the first position saved another one (pure): it brought its task forward. Unknown positions show nothing. */
export function movedPosition(from:SavedPosition|null|undefined,to:SavedPosition|null|undefined):boolean{
 return samePosition(from,from)&&samePosition(to,to)&&!samePosition(from,to);
}

/** How a dispatch ended without finishing its task, recorded once per approval (DISPATCH_FAILURE_EVENT). */
export type DispatchFailure={taskId:string;approvalId:string;kind:string;phase:string;cause:string;signature:string;moved:boolean;releaseSha:string|null;runUrl:string|null};

/** The parts of a failure text that differ between two occurrences of the same failure are left out (pure). */
export function failureSignature(kind:string,phase:string,cause:string):string{
 return [kind,phase,cause.toLowerCase().replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{7,64}\b/g,'#').replace(/\/tmp\/\S+|\/home\/runner\/\S+/g,'#').replace(/\d+/g,'#').replace(/\s+/g,' ').trim().slice(0,400)].join('|');
}

/** Whether the testing environment failed before the candidate's tests ran (pure): it says nothing about the code. */
export const failedBeforeTests=(failure:{kind:string;phase:string;cause:string}):boolean=>
 failure.kind==='infrastructure'&&/verification infrastructure failed before candidate tests/.test(failure.cause);

/**
 * How often the latest failure happened under unchanged work, and how many runs in a row brought the work no further
 * (pure). `row` is the newest dispatch first and belongs to the project, so another dispatch, plan, task or restart never
 * starts the count again; null is a dispatch that succeeded, which ends the row. A run that brought the work forward ends
 * it as well, except that new code cannot repair a testing environment that fails before it looks at the code.
 */
export function repeatedFailures(row:Array<DispatchFailure|null>):{same:number;fruitless:number}{
 const latest=row[0];if(!latest)return {same:0,fruitless:0};
 let same=1,fruitless=latest.moved?0:1,moved=latest.moved;
 for(let index=1;index<row.length;index++){
  const newer=row[index-1]!,older=row[index];
  if(!older||newer.moved&&!(failedBeforeTests(latest)&&newer.signature===latest.signature))break;
  if(older.signature===latest.signature)same++;
  moved||=older.moved;
  if(!moved)fruitless++;
 }
 return {same,fruitless};
}
/** After this many runs in a row that brought the work no further another one needs a changed condition, whatever each of them said. */
export const FRUITLESS_RUNS=3;
export const standsStill=(count:{same:number;fruitless:number}):boolean=>count.same>=2||count.fruitless>=FRUITLESS_RUNS;

/**
 * The files of a release that the failed operation runs on (pure). Only a change of one of them can be a correction of
 * its cause; the dispatch itself is bound to the release commit, so for it every release is another condition.
 */
export function operationFile(failure:{kind:string;phase:string;cause:string},path:string):boolean{
 if(failure.phase==='dispatch')return true;
 if(failure.phase==='management')return /^(lib\/(projects|missions)|supabase\/migrations)\//.test(path);
 if(/^\.github\/(workflows\/autonomous-development\.yml$|actions\/)/.test(path))return true;
 // Only another check can change what the check says about code that stays as it is.
 if(unsolvedProblem(failure.cause))return /^scripts\/project-/.test(path);
 // A coding run takes its verifier, its host and its limits from the release; everything else comes from the project.
 return failedBeforeTests(failure)?/^scripts\/(project-|benchmark\/native-development-host)/.test(path):/^(scripts\/(project-|benchmark\/)|config\/delivery-policy\.json$)/.test(path);
}

// Status prose only: never the status, the external record or any authority column.
async function noteTaskDetail(taskId:string,detail:string){
 const db=getSupabaseAdminClient();
 const current=await db.from('agent_tasks').select('status,details').eq('id',taskId).maybeSingle<{status:string;details:string|null}>();
 if(current.error||!current.data||current.data.details===detail||!['blocked','dispatching'].includes(current.data.status))return;
 const saved=await db.from('agent_tasks').eq('id',taskId).eq('status',current.data.status).update({details:detail,updated_at:new Date().toISOString()});
 if(saved.error)throw Error('Task detail not saved');
}

/**
 * Persists a failure to produce an owner proposal or a continuation as the task's impediment.
 * One event per distinct impediment; the same impediment on an unchanged snapshot is recorded again
 * only when its retry delay has passed (each recorded retry doubles the delay). Never throws.
 */
export async function recordLifecycleImpediment(input:{taskId:string;projectId:string|null;impediment:LifecycleImpediment;snapshotHash:string|null}):Promise<boolean>{
 const {taskId,projectId,impediment,snapshotHash}=input;
 try{
  if(!projectId)throw Error('Project binding unavailable');
  const fingerprint=digest({reason:impediment.reason,detail:impediment.detail});
  const latest=await latestImpediment(projectId,taskId);
  const repeated=Boolean(latest)&&latest!.data.fingerprint===fingerprint&&(latest!.data.snapshotHash??null)===snapshotHash;
  if(repeated&&Date.now()-Date.parse(latest!.created_at)<retryDelaySeconds(latest!.data.attempt??1)*1000)return false;
  const attempt=repeated?(latest!.data.attempt??1)+1:1;
  const written=await getSupabaseAdminClient().from('project_events').insert({
   id:eventId([LIFECYCLE_IMPEDIMENT_EVENT,taskId,latest?.id??null,fingerprint,snapshotHash]),project_id:projectId,event:LIFECYCLE_IMPEDIMENT_EVENT,
   data:{taskId,reason:impediment.reason,detail:impediment.detail,fingerprint,snapshotHash,attempt,retryAfterSeconds:retryDelaySeconds(attempt),
    ...(managerDecides(impediment.reason,impediment.detail,attempt)?{handOver:true}:{})}});
  if(written.error)throw Error(brief(databaseMessage(written.error),200));
  // The step only reads and is asked again after its delay, but a project that waits for it is not at work. A release on
  // its way and the evidence of a run that just ended normally arrive within the first two looks.
  const waits=endsWithDeployment(impediment.reason)||impediment.reason===RUN_EVIDENCE_PENDING;
  if(attempt>(waits?2:1)&&!managerDecides(impediment.reason,impediment.detail,attempt))
   await holdProject({projectId,taskId,blocker:'The next coding run could not be prepared ('+impediment.reason+(impediment.detail?': '+brief(impediment.detail,500):'')+').',
    progress:'all finished work is saved.',attempted:['The same check failed '+attempt+' times.'],
    next:(endsWithDeployment(impediment.reason)?'Production has to run the newest version of main.':waits?'The result of the last run has to be recorded.':'Correct the stated cause.')
     +' No run is started meanwhile; Katie looks again from time to time and goes on once the check passes.'});
  else{
   await noteTaskDetail(taskId,impedimentText(impediment.reason,impediment.detail));
   // The next step is the manager's now, and only a running project reaches its manager.
   if(managerDecides(impediment.reason,impediment.detail,attempt)){
    const reached=await getSupabaseAdminClient().from('work_projects').eq('id',projectId).eq('status','blocked').eq('impediment->>heldFailure','true')
     .update({status:'running',detail:impedimentText(impediment.reason,impediment.detail),updated_at:new Date().toISOString()});
    if(reached.error)throw Error(brief(databaseMessage(reached.error),200));
   }
  }
  return true;
 }catch(error){
  console.error('[Delivery] Lifecycle impediment not recorded',{taskId,reason:impediment.reason,detail:impediment.detail,cause:error instanceof Error?error.message:'unknown'});
  return false;
 }
}

/**
 * Persists why a live approval was not dispatched: one event per approval and typed reason, plus the task detail.
 * A refused claim is explained with the capacity gate's own report. Never throws.
 */
export async function recordDispatchRefusal(approval:{id:string;task_id:string;project_id:string},reason:string,detail?:unknown):Promise<boolean>{
 try{
  const db=getSupabaseAdminClient();
  const seen=await db.from('project_events').select('id').eq('project_id',approval.project_id).eq('event',DISPATCH_REFUSAL_EVENT)
   .eq('data->>approvalId',approval.id).eq('data->>reason',reason).limit(1).returns<{id:string}>();
  if(seen.error)throw Error('Dispatch refusal history unavailable');
  if(seen.data?.length)return false;
  let report:unknown=detail===undefined?null:detail instanceof Error?{message:brief(detail.message,400)}:detail;
  if(reason==='claim_refused'&&report===null){
   const gate=await db.rpc<DeliveryCapacity>('developer_delivery_capacity',{p_task:approval.task_id});
   if(!gate.error&&gate.data)report={guaranteed:gate.data.guaranteed,shortages:gate.data.shortages,approvalId:gate.data.approvalId??null,consumed:gate.data.consumed??null};
  }
  const written=await db.from('project_events').insert({id:eventId([DISPATCH_REFUSAL_EVENT,approval.id,reason]),project_id:approval.project_id,event:DISPATCH_REFUSAL_EVENT,
   data:{taskId:approval.task_id,approvalId:approval.id,reason,detail:report}});
  if(written.error)throw Error(brief(databaseMessage(written.error),200));
  await noteTaskDetail(approval.task_id,refusalText(reason,report));
  return true;
 }catch(error){
  console.error('[Delivery] Dispatch refusal not recorded',{approvalId:approval.id,reason,cause:error instanceof Error?error.message:'unknown'});
  return false;
 }
}

/** Persists how a dispatch ended: one event per approval. Throws when it cannot be written: an unrecorded failure must not be followed. */
export async function recordDispatchFailure(projectId:string,failure:DispatchFailure):Promise<void>{
 const written=await getSupabaseAdminClient().from('project_events').insert({id:eventId([DISPATCH_FAILURE_EVENT,failure.approvalId]),project_id:projectId,event:DISPATCH_FAILURE_EVENT,data:failure});
 if(written.error)throw Error(brief(databaseMessage(written.error),200));
}

/** Persists what changed since a repeated failure and allows its one further attempt. Throws when it cannot be written. */
export async function recordConditionChange(projectId:string,failure:DispatchFailure,change:Record<string,unknown>):Promise<void>{
 const written=await getSupabaseAdminClient().from('project_events').insert({id:eventId([CONDITION_CHANGE_EVENT,failure.approvalId]),project_id:projectId,event:CONDITION_CHANGE_EVENT,
  data:{taskId:failure.taskId,approvalId:failure.approvalId,cause:failure.cause,...change}});
 if(written.error&&!/duplicate/i.test(databaseMessage(written.error)))throw Error(brief(databaseMessage(written.error),200));
}

/**
 * States that a project stands still on a failure that is not resolved: its status, the blocker, the last progress and
 * the next action, and tells its owner. The database does it once per blocker (project_hold_failure). Throws when it
 * cannot be written.
 */
export async function holdProject(input:{projectId:string;taskId:string;blocker:string;progress:string;next:string;attempted:string[]}):Promise<void>{
 const detail=holdText(input);
 const held=await getSupabaseAdminClient().rpc('project_hold_failure',{p_project:input.projectId,p_task:input.taskId,p_detail:detail,
  p_impediment:{kind:'blocked',step:'development',impediment:brief(input.blocker,900),attempted:input.attempted,minimumAction:input.next,lastProgress:input.progress}});
 if(held.error)throw Error(brief(databaseMessage(held.error),200));
 await noteTaskDetail(input.taskId,detail);
}

/** What a stopped project says everywhere: the blocker, the last progress and what happens next. */
export function holdText(input:{blocker:string;progress:string;next:string}):string{
 return 'Stopped: '+brief(input.blocker,900)+'\n\nLast progress: '+input.progress+'\n\nNext: '+input.next;
}

/** The words of a stop after the same failure twice, or after two repairs that did not solve the same problem. */
export function repeatedFailureHold(failure:DispatchFailure,count:{same:number;fruitless:number},progress:string):{blocker:string;progress:string;next:string;attempted:string[]}{
 const unsolved=unsolvedProblem(failure.cause),latest=failure.runUrl?' Latest: '+failure.runUrl:'';
 if(unsolved)return {progress,attempted:['Two different repairs; their results are kept with the run.'+latest],
  blocker:unsolved.defect==='application'?'Two repairs did not solve the same problem: '+brief(unsolved.text,500)
   :'The automatic check looks wrong, not the project. What the developer measured: '+brief(unsolved.text,500),
  next:(unsolved.defect==='application'?'The cause has to be found first. ':'The check has to be examined; it was not changed and nothing was accepted. ')
   +'All saved work is kept and no further repair is started. Katie makes exactly one new attempt from the saved work once a release changes the check, or when you reply "continue".'};
 const testing=failedBeforeTests(failure);
 return {blocker:(testing?'The testing environment failed before any test of the project ran':'The coding step failed')+(count.same>1?', '+count.same+' times in the same way: ':'; '+count.fruitless+' runs in a row brought the work no further. The latest said: ')+brief(failure.cause,500),progress,
  next:(testing?'The testing environment has to be corrected. The finished code is kept and is not written again. ':'The stated cause has to be corrected. All saved work is kept. ')
   +'Nothing is tried again before that. Katie makes one new attempt from the saved work once a release changes the part that failed, or when you reply "continue" after correcting the cause.',
  attempted:[(count.same>1?count.same+' runs ended with this failure.':count.fruitless+' runs in a row changed nothing.')+latest]};
}

const CREDIT_PAUSE='provider_credit';
export type CreditPause={since:string;latestId:string;nextAttemptAt:string};
const creditPauses=(projectId:string,approvalId:string,ascending:boolean)=>getSupabaseAdminClient().from('project_events').select('id,data,created_at')
 .eq('project_id',projectId).eq('event',DISPATCH_PAUSE_EVENT).eq('data->>approvalId',approvalId).eq('data->>reason',CREDIT_PAUSE)
 .order('created_at',{ascending}).limit(1).returns<{id:string;data:{nextAttemptAt:string};created_at:string}>();

/** The pause of an approval whose run the provider refused for want of credit, or null. Throws when it cannot be read. */
export async function creditPause(projectId:string,approvalId:string):Promise<CreditPause|null>{
 const [first,latest]=await Promise.all([creditPauses(projectId,approvalId,true),creditPauses(projectId,approvalId,false)]);
 if(first.error||latest.error)throw Error('Credit pause history unavailable');
 return first.data?.[0]&&latest.data?.[0]?{since:first.data[0].created_at,latestId:latest.data[0].id,nextAttemptAt:latest.data[0].data.nextAttemptAt}:null;
}

/**
 * Persists that a task waits because the provider's account cannot pay, and when the account is looked at next. The
 * owner is told once, with the first record. Two passes at the same time write one record; the other one throws.
 */
export async function recordCreditPause(input:{taskId:string;projectId:string;approvalId:string;providerCode:string},held:CreditPause|null):Promise<void>{
 const {taskId,projectId,approvalId,providerCode}=input,db=getSupabaseAdminClient(),text=creditPauseText(providerCode);
 if(!held){
  await holdProject({projectId,taskId,blocker:text,progress:'all finished work is saved.',attempted:['OpenAI refused the request ('+providerCode+').'],
   next:'Restore the credit or the limit of the OpenAI account. The work then goes on by itself from where it stopped.'});
 }
 const written=await db.from('project_events').insert({id:eventId([DISPATCH_PAUSE_EVENT,taskId,approvalId,'credit',held?.latestId??null]),project_id:projectId,event:DISPATCH_PAUSE_EVENT,
  data:{taskId,approvalId,reason:CREDIT_PAUSE,providerCode,nextAttemptAt:new Date(Date.now()+retryDelaySeconds(1)*1000).toISOString()}});
 if(written.error)throw Error(brief(databaseMessage(written.error),200));
}

/** What the owner is told about a pause for want of credit. */
export function creditPauseText(providerCode:string):string{
 return 'Paused: OpenAI refuses the coding work because '+(/limit/.test(providerCode)?'a spending or usage limit of the account is reached':'the account has no credit left')+' ('+providerCode+'). '
  +'Finished work is saved and nothing is tried again while this lasts. Katie looks at the account every '+Math.round(retryDelaySeconds(1)/60)+' minutes and goes on by itself from the saved work once OpenAI accepts requests again.';
}

/** Status prose for a recorded impediment. */
export function impedimentText(reason:string,detail:ImpedimentDetail):string{
 if(endsWithDeployment(reason))return 'Development paused ('+reason+'). Production must run the qualified main commit. Katie will recheck the release and continue from the saved task without a new approval.';
 return 'The owner proposal or continuation for this task could not be prepared ('+reason+(detail?': '+brief(detail,500):'')+'). Katie retries automatically; saved work and authority are unchanged.';
}

/** Status prose for a recorded dispatch refusal. */
export function refusalText(reason:string,detail:unknown):string{
 return 'The approved run was not dispatched ('+reason+(detail?': '+brief(detail,500):'')+'). '+(reason==='dispatch_transport_failed'
  ?'Its single dispatch claim is kept. A claimed dispatch for which nothing is granted is recorded as a continuable stop once no run of it can still start work; the task then continues under its plan.'
  :'Nothing was started or spent for it.');
}
