// Credential-free rules for one native development run. The trusted host, the
// lifecycle controller, the metered gateway and the server-side receipt reader
// share these definitions. Nothing here grants authority, reserves tokens or
// changes a ledger: the approved delivery plan only ever narrows what a run may do.
import {createHash} from 'node:crypto';

// Every tunable of a native run lives in this one object.
export const NATIVE_RUN_POLICY=Object.freeze({
 version:'native-run-policy-v1',
 // The graceful deadline must end a run before the workflow build job is killed:
 // jobTimeoutSeconds mirrors the job's timeout-minutes, the allowances cover
 // checkout/installation before the host starts and checkpoint/artifact upload after it stops.
 jobTimeoutSeconds:19800,
 jobSetupAllowanceSeconds:900,
 shutdownGraceSeconds:900,
 // One deterministic verification is killed after verificationTimeoutSeconds and
 // never outlives the run deadline. It is started when verificationFloorSeconds
 // plus the margin are left: that is above what one takes whose suite runs in
 // several sandboxes. One that needs longer ends with the run, and the next run
 // starts with it and has all of its time.
 // The value stays above the sum of the verifier's own stage limits (typecheck,
 // repository gate, fallback build) plus its browser stages, so that a stage that
 // does not end is named by the verifier instead of being killed here.
 verificationFloorSeconds:3600,
 verificationTimeoutSeconds:11400,
 verificationStartMarginSeconds:300,
 // A paid phase is not started with less remaining time than its floor. When the
 // same stage was measured before, the largest measurement times the margin is
 // used instead, never below the floor and never above the ceiling.
 phaseStartFloorSeconds:Object.freeze({implementation:1800,repair:1200,review:900,'final-review':900}),
 phaseObservedMarginPercent:150,
 phaseStartCeilingSeconds:5400,
 // A running phase is ended when its grant and project could not be read for this long. An answer that shows a
 // stopped grant ends it at once, and every provider call proves the live grant by itself.
 authorityUnreadableSeconds:60,
 // The shortest run deadline a delivery plan may carry. Every other bound of a
 // plan is validated by the database against the platform maxima; the host only
 // requires values it can enforce (non-negative safe integers).
 planLimits:Object.freeze({minRunSeconds:60}),
 // A problem is repaired at most this often in vain, over all runs, plans, assignments and missions of a project.
 repairsPerCause:2,
 // Bounded evidence sizes (characters).
 stopDetailLimit:400,
 stopSummaryLimit:1600,
 stopFailedStagesLimit:12,
 repairFindingsLimit:16000,
 earlierRepairsLimit:6000,
 repairChangeLimit:2400,
 reviewFindingsLimit:8000,
 verificationLogTailLimit:4000,
 structuredFailuresPerStage:25,
 structuredFailureTextLimit:600,
 // The verifier's own bound for one stage detail (why it failed, was skipped or stayed inconclusive); kept whole.
 structuredStageDetailLimit:1200,
 structuredPlatformFindingsLimit:32,
 structuredSummaryLimit:6000,
 structuredBytesLimit:262144,
 verificationFileBytesLimit:2097152,
 // Durable checkpoint evidence upkeep (server): a run is noted as unable to
 // provide diagnostics only after it has been settled this long; at most
 // upkeepBatch runs are examined per pass out of the pendingLimit newest.
 checkpointEvidence:Object.freeze({unavailableAfterSeconds:3600,upkeepBatch:2,pendingLimit:50})
});

const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']'
 :value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value??null);
const sha256=text=>createHash('sha256').update(text).digest('hex');
const SAFE=Number.MAX_SAFE_INTEGER;
const integer=(value,min,max=SAFE)=>Number.isSafeInteger(value)&&value>=min&&value<=max;

// Plan phase keys (CONTRACT: delivery-plan-v1) by lifecycle phase label.
export const NATIVE_PLAN_PHASES=Object.freeze({implementation:'implementation',repair:'repair',review:'review','final-review':'final_review'});

// Reads the approved delivery plan from the approval authority the host already
// loaded. Returns null for an authority without a plan (legacy approval); throws
// NATIVE_DELIVERY_PLAN_INVALID when a plan is present but cannot be enforced.
// The plan may be stored bare (delivery: kind delivery-plan-v1, with the owner
// decision's lineage beside it in deliveryAuthorization) or inside the delivery
// authorization itself (delivery: kind delivery-authorization-v1 with .plan).
export function readNativeDeliveryPlan(authority,policy=NATIVE_RUN_POLICY){
 const delivery=authority?.delivery;
 if(delivery===undefined||delivery===null)return null;
 const invalid=()=>{throw Error('NATIVE_DELIVERY_PLAN_INVALID');};
 if(typeof delivery!=='object'||Array.isArray(delivery))invalid();
 const wrapped=delivery.kind==='delivery-authorization-v1';
 const plan=wrapped?delivery.plan:delivery;
 if(!plan||typeof plan!=='object'||Array.isArray(plan)||plan.kind!=='delivery-plan-v1')invalid();
 const beside=authority.deliveryAuthorization;
 if(!wrapped&&beside!==undefined&&beside!==null&&(typeof beside!=='object'||Array.isArray(beside)||beside.kind!=='delivery-authorization-v1'))invalid();
 const lineage=wrapped?delivery:beside??null;
 const native=plan.native,limits=policy.planLimits;
 if(!native||typeof native!=='object'||Array.isArray(native)||typeof native.model!=='string'||!native.model.trim())invalid();
 const phases={};
 for(const [label,key] of Object.entries(NATIVE_PLAN_PHASES)){
  const cap=native.phases?.[key];
  if(!cap||!integer(cap.maxCalls,0)||!integer(cap.maxTokens,0)||
     (cap.maxCalls===0)!==(cap.maxTokens===0)||cap.maxTokens<cap.maxCalls)invalid();
  phases[label]=Object.freeze({maxCalls:cap.maxCalls,maxTokens:cap.maxTokens});
 }
 const rounds=native.rounds;
 if(!rounds||!integer(rounds.maxRepairs,0)||!integer(rounds.maxReviews,0))invalid();
 if(!integer(native.run?.timeoutSeconds,limits.minRunSeconds))invalid();
 if(!integer(native.maxCalls,0)||!integer(native.maxTokens,0))invalid();
 // The executor's own worst case (every bounded phase instance at its cap) must
 // fit inside the totals the capacity gate guaranteed. A plan that promises
 // less than its own phase caps could run a ledger dry mid-way: refuse it.
 const worst=field=>phases.implementation[field]+rounds.maxRepairs*phases.repair[field]+rounds.maxReviews*phases.review[field]+phases['final-review'][field];
 if(!(worst('maxCalls')<=native.maxCalls)||!(worst('maxTokens')<=native.maxTokens))invalid();
 if(lineage){
  if(lineage.maxDispatches!==undefined&&!integer(lineage.maxDispatches,1))invalid();
  if(lineage.ordinal!==undefined&&!integer(lineage.ordinal,1))invalid();
 }
 // Round counters continue across the runs of one owner decision and start
 // again with the next one. The identity therefore excludes per-run fields
 // (ordinal, window end) and includes the immutable facts the plan was built from.
 const text=value=>typeof value==='string'&&value?value:null;
 const key=sha256(canonical({root:text(lineage?.rootApprovalId),planDigest:text(lineage?.planDigest),
  kind:plan.kind,policyDigest:text(plan.policyDigest),checkpoint:plan.basis?.checkpoint??null,native}));
 return Object.freeze({key,model:native.model,phases:Object.freeze(phases),
  rounds:Object.freeze({implementations:phases.implementation.maxCalls>0?1:0,maxRepairs:rounds.maxRepairs,maxReviews:rounds.maxReviews,finalReviews:phases['final-review'].maxCalls>0?1:0}),
  timeoutSeconds:native.run.timeoutSeconds,maxCalls:native.maxCalls,maxTokens:native.maxTokens,
  rootApprovalId:text(lineage?.rootApprovalId),
  ordinal:integer(lineage?.ordinal,1)?lineage.ordinal:null,
  maxDispatches:integer(lineage?.maxDispatches,1)?lineage.maxDispatches:integer(native.maxDispatches,1)?native.maxDispatches:null});
}

// Round counters of one plan. They are stored in the checkpoint record so the
// next run of the same owner decision resumes the count.
export const emptyNativeRounds=key=>({key,implementations:0,repairs:0,reviews:0,finals:0});
export function validNativeRounds(value){
 return Boolean(value)&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).sort().join()==='finals,implementations,key,repairs,reviews'&&
  typeof value.key==='string'&&/^[a-f0-9]{64}$/.test(value.key)&&
  ['implementations','repairs','reviews','finals'].every(field=>integer(value[field],0));
}
// Every started phase instance takes one slot, including an instance that was
// interrupted and has to be started again: the plan totals are the sum of the
// per-instance caps over these slots and must hold in the worst case.
//  implementation: the single implementation slot, afterwards a repair round;
//  repair: a repair round; review: a review round;
//  final-review: the single final-review slot, afterwards a review round.
// bounds === null means an authority kind without a delivery plan (unbounded
// legacy execution); the caller decides whether such an authority may start.
export function takeNativeRound(bounds,rounds,phase){
 if(!Object.hasOwn(NATIVE_PLAN_PHASES,phase))throw Error('NATIVE_PHASE_UNKNOWN');
 if(!bounds)return {allowed:true,rounds:rounds??null,budget:null,caps:null};
 const current=validNativeRounds(rounds)&&rounds.key===bounds.key?rounds:emptyNativeRounds(bounds.key);
 const limit=bounds.rounds,usable=label=>bounds.phases[label].maxCalls>0;
 const take=(field,budget)=>({allowed:true,rounds:{...current,[field]:current[field]+1},budget,caps:bounds.phases[budget]});
 if(phase==='implementation'&&current.implementations<limit.implementations&&usable('implementation'))return take('implementations','implementation');
 if(['implementation','repair'].includes(phase)&&current.repairs<limit.maxRepairs&&usable('repair'))return take('repairs','repair');
 if(phase==='final-review'&&current.finals<limit.finalReviews&&usable('final-review'))return take('finals','final-review');
 if(['review','final-review'].includes(phase)&&current.reviews<limit.maxReviews&&usable('review'))return take('reviews','review');
 return {allowed:false,rounds:current,budget:null,caps:null};
}

// Counts admitted calls and tokens of the running phase instance. The gateway
// asks before every database reservation; a request that would exceed a cap is
// denied and nothing is reserved for it. Token use mirrors the ledger: settled
// actual tokens plus the reservations of calls that are not settled yet.
export function createNativePhaseBudget(){
 let active=null;
 const held=()=>[...active.pending.values()].reduce((sum,tokens)=>sum+tokens,0);
 const view=()=>active?{phase:active.phase,budget:active.budget,maxCalls:active.maxCalls,maxTokens:active.maxTokens,calls:active.calls,
  settledTokens:active.settledTokens,heldTokens:held(),exhausted:active.exhausted}:null;
 return {
  begin({phase,budget,caps}){
   if(!caps){active=null;return null;}
   if(!integer(caps.maxCalls,0)||!integer(caps.maxTokens,0))throw Error('NATIVE_PHASE_BUDGET_INVALID');
   active={phase,budget,maxCalls:caps.maxCalls,maxTokens:caps.maxTokens,calls:0,settledTokens:0,pending:new Map(),exhausted:null};
   return view();
  },
  admit(requestKey,tokens){
   if(!active)return;
   if(typeof requestKey!=='string'||!requestKey||active.pending.has(requestKey)||!integer(tokens,1))throw Error('GATEWAY_PHASE_BUDGET_INVALID');
   if(active.calls+1>active.maxCalls){active.exhausted??='calls';throw Error('GATEWAY_PHASE_BUDGET_EXHAUSTED');}
   if(active.settledTokens+held()+tokens>active.maxTokens){active.exhausted??='tokens';throw Error('GATEWAY_PHASE_BUDGET_EXHAUSTED');}
   active.calls++;active.pending.set(requestKey,tokens);
  },
  // Only for a request the database positively refused to reserve: no provider
  // call was made and no hold exists for it.
  release(requestKey){
   if(!active||!active.pending.has(requestKey))return;
   active.pending.delete(requestKey);active.calls--;
  },
  // An unknown amount keeps its whole reservation counted.
  settle(requestKey,actualTokens){
   if(!active||!active.pending.has(requestKey))return;
   const reserved=active.pending.get(requestKey);active.pending.delete(requestKey);
   active.settledTokens+=integer(actualTokens,0)?actualTokens:reserved;
  },
  snapshot:view,
  end(){const last=view();active=null;return last;}
 };
}

// The graceful deadline of one run. A paid phase or a verification is started
// only when it can finish before the deadline; a phase still running at the
// deadline is ended by the host with its work in progress preserved.
export function createNativeRunDeadline({startedAt,timeoutSeconds,authorityEndsAt=null,policy=NATIVE_RUN_POLICY,now=Date.now}){
 if(!Number.isFinite(startedAt)||!integer(timeoutSeconds,1))throw Error('NATIVE_RUN_DEADLINE_INVALID');
 const ceiling=policy.jobTimeoutSeconds-policy.jobSetupAllowanceSeconds-policy.shutdownGraceSeconds;
 if(!(ceiling>0))throw Error('NATIVE_RUN_DEADLINE_INVALID');
 let deadlineAt=startedAt+Math.min(timeoutSeconds,ceiling)*1000;
 // Authority that ends earlier ends the run earlier; it never extends it.
 if(Number.isFinite(authorityEndsAt))deadlineAt=Math.min(deadlineAt,authorityEndsAt-policy.shutdownGraceSeconds*1000);
 const remainingSeconds=()=>Math.floor((deadlineAt-now())/1000);
 const requiredSeconds=(kind,observations=[])=>{
  if(kind==='verification')return Math.min(policy.verificationFloorSeconds,policy.verificationTimeoutSeconds)+policy.verificationStartMarginSeconds;
  const floor=policy.phaseStartFloorSeconds[kind];
  if(!integer(floor,1))throw Error('NATIVE_PHASE_UNKNOWN');
  const stage=({review:'initial_review','final-review':'final_review'})[kind]??kind;
  const measured=(Array.isArray(observations)?observations:[]).filter(o=>o?.stage===stage&&Number.isFinite(o.seconds)&&o.seconds>0).map(o=>Math.ceil(o.seconds));
  if(!measured.length)return floor;
  return Math.min(policy.phaseStartCeilingSeconds,Math.max(floor,Math.ceil(Math.max(...measured)*policy.phaseObservedMarginPercent/100)));
 };
 return {deadlineAt,remainingSeconds,requiredSeconds,
  canStart(kind,observations){const required=requiredSeconds(kind,observations),remaining=remainingSeconds();return {allowed:remaining>=required,required,remaining};}};
}

// Typed stop reasons (CONTRACT section 4). Terminal reasons end the owner's
// authorization; the others may be continued by the system under the same decision.
// `no_progress` is terminal for the release that produced it: the database admits the
// plan's next run only when the qualified release is a different one
// (developer_delivery_continuation_plan), and the host retries the recorded stop only
// under that newly issued authority.
export const NATIVE_STOP_KINDS=Object.freeze(['capacity_not_guaranteed','plan_exhausted','no_progress','run_time_exhausted','infrastructure','scope_or_authority']);
const TERMINAL_STOPS=new Set(['plan_exhausted','no_progress','scope_or_authority']);
export const nativeStopContinuable=kind=>NATIVE_STOP_KINDS.includes(kind)&&!TERMINAL_STOPS.has(kind);
export const NATIVE_STOP_PHASES=Object.freeze(['pregrant','implementation','verification','review','repair','final-review','completion']);
const plain=(value,limit)=>String(value??'').replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,limit);
// Bounded, self-consistent stop record for diagnostics and the completion receipt.
export function nativeStop({kind,phase,detail,verification},policy=NATIVE_RUN_POLICY){
 if(!NATIVE_STOP_KINDS.includes(kind))throw Error('NATIVE_STOP_KIND_INVALID');
 const stop={kind,phase:NATIVE_STOP_PHASES.includes(phase)?phase:'implementation',continuable:nativeStopContinuable(kind),
  detail:plain(detail,policy.stopDetailLimit)||kind};
 if(verification&&typeof verification==='object'&&typeof verification.passed==='boolean'){
  stop.verification={head:/^[a-f0-9]{40}$/.test(verification.head??'')?verification.head:null,passed:verification.passed,
   failedStages:(Array.isArray(verification.failedStages)?verification.failedStages:[]).filter(id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(id)).slice(0,policy.stopFailedStagesLimit),
   failures:integer(verification.failures,0)?verification.failures:0,
   summary:plain(verification.summary,policy.stopSummaryLimit)};
 }
 return stop;
}
// The provider's codes for an account that cannot pay for a request: its credit is used up, or a spending or usage limit
// is reached. Nothing is generated, and asking again gives the same answer until somebody changes the account.
const CREDIT_CODES=new Set(['credit_balance_exhausted','insufficient_quota','billing_hard_limit_reached',
 'organization_spend_limit_exceeded','project_spend_limit_exceeded','api_key_spend_limit_exceeded','organization_usage_limit_exceeded']);
export const providerCreditExhausted=code=>CREDIT_CODES.has(code);
// The stop of such a run says so in its detail. It is an infrastructure stop: the plan goes on from the checkpoint.
const CREDIT_STOP='NATIVE_PROVIDER_CREDIT_EXHAUSTED: ';
export const creditStopDetail=code=>CREDIT_STOP+code;
export function creditStopCode(detail){
 const code=typeof detail==='string'&&detail.startsWith(CREDIT_STOP)?detail.slice(CREDIT_STOP.length):null;
 return providerCreditExhausted(code)?code:null;
}
// A request that the spending ceiling of the project refused. Nothing is wrong with the run: it goes on from its checkpoint
// once the owner raised the ceiling, and until then the project is not taken up (project_spending_hold).
export const SPENDING_STOP='PROJECT_SPENDING_CEILING: the spending limit of the project is reached';
// The stop of a problem that stays after its last repair names the problem and where its defect lies: in the application,
// or in the check, when the worker measured the application as correct. It never passes anything; it only says who acts next.
const UNSOLVED={application:'Two repairs did not solve the same problem: ',verification:'The check itself looks wrong, not the application: '};
export const unsolvedStopDetail=(defect,text)=>UNSOLVED[defect]+text;
export function unsolvedProblem(detail){
 const text=String(detail??'').replace(/^NATIVE_REPAIR_NO_PROGRESS: /,'');
 const defect=Object.keys(UNSOLVED).find(kind=>text.startsWith(UNSOLVED[kind]));
 return defect?{defect,text:text.slice(UNSOLVED[defect].length)}:null;
}
// The database itself answers that the capacity function does not exist
// (PostgreSQL undefined_function, or the REST layer's function-not-found): a
// schema from before delivery plans. No other failure is evidence of that.
export const nativeCapacityFunctionAbsent=error=>['42883','PGRST202'].includes(String(error?.code??''));
// A stop decided by trusted control code carries its kind explicitly.
export function nativeStopError(kind,phase,detail){
 if(!NATIVE_STOP_KINDS.includes(kind))throw Error('NATIVE_STOP_KIND_INVALID');
 const code=({capacity_not_guaranteed:'NATIVE_CAPACITY_NOT_GUARANTEED',plan_exhausted:'NATIVE_PLAN_EXHAUSTED',no_progress:'NATIVE_REPAIR_NO_PROGRESS',
  run_time_exhausted:'NATIVE_RUN_TIME_EXHAUSTED',infrastructure:'NATIVE_INFRASTRUCTURE_FAILED',scope_or_authority:'NATIVE_SCOPE_OR_AUTHORITY_STOPPED'})[kind];
 return Object.assign(Error(code+': '+plain(detail,NATIVE_RUN_POLICY.stopDetailLimit)),{nativeStop:{kind,phase}});
}
// Maps any failure of a run to exactly one stop reason. Unknown denials of the
// trusted host are terminal: only positively identified transient conditions
// may be continued without a new owner decision.
export function classifyNativeStop({error,gatewayFailure=null}={}){
 const explicit=error?.nativeStop?.kind;
 if(NATIVE_STOP_KINDS.includes(explicit))return explicit;
 const message=String(error?.message??'');
 if(gatewayFailure==='plan-exhausted'||/^NATIVE_PLAN_EXHAUSTED\b/.test(message)||/^NATIVE_MANAGEMENT_CORRECTION_REQUIRED\b/.test(message))return 'plan_exhausted';
 if(/^NATIVE_REPAIR_NO_PROGRESS\b/.test(message))return 'no_progress';
 if(/^NATIVE_CAPACITY_NOT_GUARANTEED\b/.test(message))return 'capacity_not_guaranteed';
 if(gatewayFailure==='deadline'||/^NATIVE_RUN_TIME_EXHAUSTED\b/.test(message))return 'run_time_exhausted';
 if(['authorization','host-stop','admission','request-schema'].includes(gatewayFailure))return 'scope_or_authority';
 if(['upstream-uncertain','provider-credit','spending-ceiling','gateway-failure','authority-unreadable'].includes(gatewayFailure))return 'infrastructure';
 if(/NATIVE_PROJECT_SCOPE_FAILED|NATIVE_WIP_CHECKPOINT_DENIED|NATIVE_WIP_RECOVERY_DENIED|NATIVE_REVIEW_CANDIDATE_MISMATCH|NATIVE_RECOVERY_|NATIVE_SCOPE_OR_AUTHORITY_STOPPED|protected Git commit ancestry|review candidate changed|authority stopped or expired|grant stopped or expired/.test(message))return 'scope_or_authority';
 if(/NATIVE_VERIFICATION_INFRASTRUCTURE|NATIVE_INFRASTRUCTURE_FAILED|deterministic verification infrastructure failed|deterministic verification interrupted|NATIVE_VISUAL_CAPTURE_REQUIRED_BEFORE_REVIEW|missing independent|invalid independent review|NATIVE_REVIEW_INVALID|NATIVE_LINKED_RECEIPT_NOT_RECONCILED|authoritative reconciliation of pending provider charges/.test(message))return 'infrastructure';
 if(/^NATIVE_HOST_DENIED: native (?:implementation|repair|review|final-review) failed; evidence retained$/.test(message))return 'infrastructure';
 if(/^NATIVE_HOST_DENIED\b/.test(message))return 'scope_or_authority';
 return 'infrastructure';
}
