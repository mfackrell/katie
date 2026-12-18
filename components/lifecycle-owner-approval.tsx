'use client';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {ownerSessionBearer} from '@/lib/tools/browser-owner-session';
import type {DeliveryStoredProposal} from '@/lib/projects/lifecycle-owner-types';

type Position={cumulativeTokens:number;developmentTokens:number;developmentCalls:number;completionCalls:number;completionTokens:number;assessmentTokens:number;assessmentCalls:number|null;expiresAt:number|null;ceilingMicrousd:string;accountEncumberedTokens?:number;developmentConsumedCalls?:number;developmentEncumberedTokens?:number;committedMicrousd?:string;outstandingMicrousd?:string;durationSeconds?:number|null};
type Proposal={version?:'lifecycle-owner-proposal-v1';id:string;binding:{taskId:string;projectId:string;scopeHash:string};checkpointSha:string;renewal?:{kind:'expired-unused-ordinary-v1';cutoffMs:number;projectWindow?:{priorCutoff:string}};scope:unknown;acceptance:unknown;currentPhase:string;completed:string[];remaining:string[];shortages:string[];uncertainties:string[];evidence:unknown;current:Position;proposed:Position;additions:{tokens:number;nativeCalls:number;developmentTokens:number;completionCalls:number;assessmentTokens:number;assessmentCalls:number};estimatedIncrementalMicrousd:string|null;conservativeIncrementalMicrousd:string|null;knownEstimatedIncrementalMicrousd?:string|null;unestimatedCostStages?:string[];expiresAt:number};
type InitialProposal={version:'ordinary-native-authorization-v1';id:string;binding:{taskId:string;projectId:string;scopeHash:string};current:{nativeAuthorityEstablished:false;executionExpiresAt?:number;projectTokens:number;projectEncumberedTokens:number};proposed:Position&{perCallMicrousd:string;durationSeconds:number};model:string;scope:unknown;expiresAt:number;monetarySemantics:string};
type DeliveryPlan={
 version:'delivery-capacity-v2';nativeCalls:number;nativeTokens:number;initialReviewCalls:number;
 repairRounds:number;repairCallsPerRound:number;visualCallsPerRound:number;visualProfiles:number;
 directorTurns:number;directorTokens:number;openExceptions:number;missionSlots:number;slotsRequired:number;
 organizationCeilingMicrousd:string;organizationHeldMicrousd:string;directorExposureAtCurrentRates:string;
 maximumNativeMicrousd:string;packageCurrentMicrousd:string;packageProposedMicrousd:string;packageHeldMicrousd:string;
 composer:{current:number;proposed:number};reviewer:{current:number;proposed:number};
 assignmentTokens:number;callsPerAssignment:number;
};
type Result={state:string;taskId?:string;proposal?:Proposal|InitialProposal|DeliveryStoredProposal;error?:string;reasons?:string[]};
// Delivery proposals stay valid for days; their status is re-read on this interval, never only at expiry.
const DELIVERY_STATUS_POLL_MS=60000;
const isDelivery=(p:Result['proposal']):p is DeliveryStoredProposal=>Boolean(p&&'authorization' in p&&p.authorization==='delivery-authorization-v1');
const dollars=(v:string|null|undefined)=>{if(v==null||!/^\d+(?:\.\d+)?$/.test(v))return 'Unknown';const cents=(BigInt(v.split('.')[0])+5000n)/10000n;return '$'+(cents/100n).toLocaleString('en-US')+'.'+(cents%100n).toString().padStart(2,'0');};
const exactDollars=(v:string|null|undefined)=>v&&/^\d+$/.test(v)?'$'+(BigInt(v)/1000000n).toString()+'.'+v.padStart(6,'0').slice(-6):'Unknown';
const number=(v:number|null|undefined)=>v==null||!Number.isFinite(v)?'Unknown':v.toLocaleString();
const date=(v:number|null)=>v==null?'At authenticated approval':new Date(v).toLocaleString();
const statuses:Record<string,string>={pending:'Awaiting owner approval',approved:'Amendment authorized; continuation queued',rejected:'Owner rejected; saved work remains recoverable',expired:'Proposal expired; refresh to review current requirements',stale:'Proposal stale. Katie will check for a fresh proposal when this one expires.',resumed:'Same-task continuation resumed',continuation_failed:'Continuation needs engineering recovery; approved history and saved work retained',evidence_required:'More reliable evidence is required',admission_denied:'Existing admission controls deny continuation',not_required:'No additional resource authority required'};

// A native modal enters the browser top layer, independent of chat stacking/overflow.
const modalCss=`
.katie-lifecycle-dialog { box-sizing:border-box; position:fixed; inset:0; margin:auto; padding:0; width:min(46rem,calc(100% - 24px)); max-width:none; max-height:calc(100dvh - 24px); border:1px solid #71717a; border-radius:16px; background:#18181b; color:#fafafa; color-scheme:dark; overflow:hidden; box-shadow:0 24px 80px #0008; }
.katie-lifecycle-dialog[open] { display:flex; flex-direction:column; }
.katie-lifecycle-dialog::backdrop { background:rgba(0,0,0,.68); }
.katie-lifecycle-dialog *, .katie-lifecycle-dialog *::before, .katie-lifecycle-dialog *::after { box-sizing:border-box; }
.katie-lifecycle-header { flex:none; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 18px; border-bottom:1px solid #71717a; }
.katie-lifecycle-header h3 { margin:0; font-size:1.125rem; font-weight:600; }
.katie-lifecycle-body { flex:1 1 auto; min-height:0; min-width:0; overflow:auto; overscroll-behavior:contain; -webkit-overflow-scrolling:touch; padding:16px 18px; overflow-wrap:anywhere; }
.katie-lifecycle-body table { width:100%; table-layout:fixed; font-size:.875rem; border-collapse:collapse; }
.katie-lifecycle-body th,.katie-lifecycle-body td { padding:8px 6px; text-align:left; vertical-align:top; overflow-wrap:anywhere; }
.katie-lifecycle-body pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:20rem; overflow:auto; }
.katie-lifecycle-footer { flex:none; border-top:1px solid #71717a; padding:12px 18px max(12px,env(safe-area-inset-bottom)); }
.katie-lifecycle-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:stretch; }
.katie-lifecycle-dialog button { min-height:44px; padding:8px 12px; border:1px solid #71717a; border-radius:8px; font:inherit; color:inherit; background:transparent; cursor:pointer; }
.katie-lifecycle-dialog button:disabled { opacity:.55; cursor:not-allowed; }
.katie-lifecycle-dialog button:focus-visible { outline:2px solid #0ea5e9; outline-offset:2px; }
.katie-lifecycle-dialog button[data-primary] { background:#fbbf24; color:#18181b; border-color:#fbbf24; font-weight:600; }
.katie-lifecycle-error { color:#fecaca; font-size:.875rem; margin:0 0 8px; max-height:4.5rem; overflow:auto; overflow-wrap:anywhere; }
@media (prefers-color-scheme: light) { .katie-lifecycle-dialog { background:#fff; color:#18181b; color-scheme:light; border-color:#a1a1aa; } .katie-lifecycle-error { color:#991b1b; } }
@media (max-width:540px) { .katie-lifecycle-dialog { width:calc(100% - 16px); max-height:calc(100dvh - 16px); border-radius:12px; } .katie-lifecycle-header,.katie-lifecycle-body,.katie-lifecycle-footer { padding-left:12px; padding-right:12px; } .katie-lifecycle-actions { display:grid; grid-template-columns:1fr 1fr; } .katie-lifecycle-actions button[data-primary] { grid-column:1 / -1; } }
`;

export function LifecycleOwnerApproval({chatId,onCommitted}:{chatId?:string;onCommitted?:()=>void}={}){
 const [result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [submissionError,setSubmissionError]=useState(''),[dismissedKey,setDismissedKey]=useState('');
 const dialog=useRef<HTMLDialogElement>(null);
 const epoch=useRef(0),submitting=useRef(false);
 // Authenticating retained evidence can span multiple 15s ticks. Never
 // supersede an in-flight read on a timer or let it overwrite a decision.
 const reading=useRef<AbortController|null>(null),nextPoll=useRef(0);
 const cancelPending=useCallback(()=>{
  epoch.current++;reading.current?.abort();reading.current=null;nextPoll.current=0;
 },[]);
 const refresh=useCallback(async(explicit=false)=>{
  if(submitting.current||reading.current)return;
  const current=new AbortController(),version=++epoch.current;
  reading.current=current;
  const timeout=setTimeout(()=>current.abort(),60000);
  try{
   const token=await ownerSessionBearer();
   if(version!==epoch.current||submitting.current)return;
   if(!token){setResult(null);return;}
   const query=new URLSearchParams();if(explicit)query.set('refresh','true');if(chatId)query.set('chatId',chatId);
   const response=await fetch('/api/projects/lifecycle-approval?'+query,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',signal:current.signal});
   const data:Result=await response.json();
   if(version!==epoch.current||submitting.current)return;
   // Limit repeated expensive history reads while the owner reviews the
   // proposal. Explicit refresh and server-side decision checks stay live.
   nextPoll.current=response.ok&&isDelivery(data.proposal)?Date.now()+DELIVERY_STATUS_POLL_MS
    :response.ok&&(data.state==='pending'||data.state==='stale')&&data.proposal
    ?data.proposal.expiresAt:response.ok?0:Date.now()+60000;
   setResult(data);setError(response.ok?'':data.error??'Approval status unavailable');
   if(explicit)setSubmissionError('');
  }catch(error){
   if(version!==epoch.current||submitting.current)return;
   nextPoll.current=Date.now()+60000;
   setResult(previous=>!previous||previous.state==='pending'?{state:'evidence_required'}:previous);
   throw error;
  }finally{clearTimeout(timeout);if(reading.current===current)reading.current=null;}
 },[chatId]);
 useEffect(()=>{
  let active=true;
  const check=()=>{
   if(active&&!document.hidden&&Date.now()>=nextPoll.current)
    void refresh().catch(()=>{if(active)setError('Could not refresh approval status.')});
  };
  check();const timer=setInterval(check,15000);
  return()=>{active=false;cancelPending();clearInterval(timer)};
 },[refresh,cancelPending]);
 async function decide(decision:'approved'|'rejected'){
  const proposal=result?.proposal;if(!proposal||result?.state!=='pending'||submitting.current)return;
  submitting.current=true;cancelPending();setBusy(true);setError('');setSubmissionError('');
  try{
   const token=await ownerSessionBearer();if(!token)throw Error('Sign in as the owner before deciding.');
   const response=await fetch('/api/projects/lifecycle-approval',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({taskId:proposal.binding.taskId,proposalId:proposal.id,decision}),signal:AbortSignal.timeout(60000)});
   const data=await response.json();
   if(!response.ok){
    if(response.status===409&&(data.state==='stale'||data.state==='expired')){
     setResult({...result,state:data.state});
     if(data.state==='stale')nextPoll.current=isDelivery(proposal)?Date.now()+DELIVERY_STATUS_POLL_MS:proposal.expiresAt;
    }
    throw Error(data.error??'Decision not committed. Refresh before retrying.');
   }
   setResult({...result,state:data.state});submitting.current=false;
   if(decision==='approved'&&data.state==='approved')setDismissedKey(proposal.id);
   onCommitted?.();
   // A failed status refresh must not undo a confirmed decision.
   try{await refresh()}catch{setError('Decision recorded; project status could not be refreshed.')}
  }catch(e){setSubmissionError(e instanceof Error?e.message:'Decision could not be confirmed. Refresh before retrying.');}
  finally{submitting.current=false;setBusy(false)}
 }
 const p=result?.proposal;
 // Status discovery errors without a verified proposal must not make the conversation inert.
 const actionable=Boolean(p&&result&&['pending','expired','stale','evidence_required','admission_denied','continuation_failed'].includes(result.state));
 const offerKey=p?.id??'approval-status';
 // A failed submission belongs only to the specific offer it referenced.
 useEffect(()=>{setSubmissionError('')},[offerKey]);
 const modalOpen=actionable&&dismissedKey!==offerKey;
 useEffect(()=>{
  const node=dialog.current;
  if(modalOpen&&node&&!node.open)node.showModal();
  return()=>{if(node?.open)node.close()};
 },[modalOpen,offerKey]);
 if(!result||result.state==='none'||(!p&&!error&&!submissionError))return null;
 const initial=p?.version==='ordinary-native-authorization-v1';
 const heading=initial?'Authorize the original Developer task':'Continue the original development task';
 const refreshButton=<button type="button" disabled={busy} onClick={()=>void refresh(true).catch(()=>setError('Could not refresh approval status.'))}>Refresh proposal and status</button>;
 if(!modalOpen)return <section aria-label="Development resource approval" className="shrink-0 px-3 py-2 text-sm">
  <p role="status">{error&&!p?'Development approval status unavailable':statuses[result.state]??result.state}</p>
  {actionable&&<button type="button" className="min-h-11 underline" onClick={()=>setDismissedKey('')}>Review development approval</button>}
  {error&&<p role="alert">{error}</p>}
  {!p&&error&&<button type="button" disabled={busy} className="min-h-11 underline" onClick={()=>void refresh(true).catch(()=>setError('Could not refresh approval status.'))}>Refresh proposal and status</button>}
 </section>;
 const actions=<>
  {result.state==='pending'&&p&&<>
   <button type="button" data-primary="" disabled={busy} onClick={()=>void decide('approved')}>{busy?'Recording decision…':initial?'Approve exactly this authority':'Approve exactly this amendment'}</button>
   <button type="button" disabled={busy} onClick={()=>void decide('rejected')}>{initial?'Reject authority':'Reject amendment'}</button>
  </>}
  {refreshButton}
 </>;
 const modal=(content:ReactNode)=><section aria-label="Development resource approval" className="shrink-0">
  <style>{modalCss}</style>
  <dialog ref={dialog} className="katie-lifecycle-dialog" aria-label={heading} onCancel={event=>{event.preventDefault();if(!busy)setDismissedKey(offerKey)}}>
   <header className="katie-lifecycle-header"><h3>{heading}</h3><button type="button" disabled={busy} onClick={()=>setDismissedKey(offerKey)} aria-label="Close approval">Close</button></header>
   <div className="katie-lifecycle-body" tabIndex={0} aria-label="Approval terms">{content}</div>
   <footer className="katie-lifecycle-footer">
    {(submissionError||error)&&<p role="alert" className="katie-lifecycle-error">{submissionError||error}</p>}
    <div className="katie-lifecycle-actions">{actions}</div>
   </footer>
  </dialog>
 </section>;
 if(isDelivery(p)){
  const plan=p.proposed.delivery,ceiling=p.organizationCeiling;
  return modal(<>
   <p role="status">{result.state==='stale'?'The project changed since this proposal was prepared. Katie prepares an updated proposal automatically.':statuses[result.state]??result.state}</p>
   <p className="mt-3 text-sm font-semibold">One approval carries the remaining work through implementation and repair, independent review, preview acceptance, release and live verification.</p>
   <div className="mt-3 overflow-auto"><table className="w-full text-left text-sm"><tbody>{[
    ['Maximum authorized exposure',exactDollars(p.maximumAuthorizedExposureMicrousd)],
    ['Expected cost',exactDollars(p.expectedCostMicrousd)],
    ['Coding runs',`Up to ${number(plan.native.maxDispatches)}, each up to ${number(plan.native.run.timeoutSeconds/60)} minutes`],
    ['Execution window',`${number(Math.round(p.window.seconds/3600))} hours, starting when you approve`],
    ['Organization spending ceiling',ceiling?`${exactDollars(ceiling.priorMicrousd)} → ${exactDollars(ceiling.nextMicrousd)}`:'Unchanged'],
    ['Capacity for the whole remaining work',p.guaranteedCompletion?'Confirmed on every limit':'Not confirmed'],
    ['Proposal valid until',date(p.expiresAt)],
   ].map(([label,value])=><tr key={label}><th className="py-2 pr-3 font-normal">{label}</th><td>{value}</td></tr>)}</tbody></table></div>
   <p className="mt-3 text-sm font-semibold">What this approval covers</p>
   <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{p.covers.map(item=><li key={item}>{item}</li>)}</ul>
   <p className="mt-2 text-sm">Contingency: {p.contingency.statement}</p>
   <p className="mt-2 text-sm">The maximum is a ceiling, not a charge: only actual usage is charged, at the verified price of each call. Unused capacity creates no charge.</p>
   <details className="mt-3"><summary>Review every limit this approval changes</summary><table className="w-full text-left text-xs"><thead><tr><th>Limit</th><th>Current</th><th>Approved</th></tr></thead><tbody>{p.amendments.map(a=><tr key={`${a.ledger}:${a.id??''}`}><th className="py-1 pr-2 font-normal">{a.ledger}{a.role?` (${a.role})`:''}</th><td className="pr-2">{String(a.prior)}</td><td>{String(a.next)}</td></tr>)}</tbody></table></details>
   <details className="mt-3"><summary>Review the exact proposal</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(p,null,2)}</pre></details>
  </>);
 }
 if(p?.version==='ordinary-native-authorization-v1')return modal(<>
  <p role="status">{statuses[result.state]??result.state}</p>
  <p className="mt-2 break-all">Task: {p.binding.taskId}<br/>Project: {p.binding.projectId}<br/>Approved scope: {p.binding.scopeHash}</p>
  <p className="mt-2">At proposal creation, native spending authority is not yet established. Existing project tokens: {number(p.current.projectTokens)}; already encumbered: {number(p.current.projectEncumberedTokens)}. This proposal keeps the original scope and project token ceiling.</p>
  <table className="mt-3 w-full text-left text-sm"><tbody>{[
   ['Model',p.model],['Cumulative tokens',number(p.proposed.cumulativeTokens)],['Development tokens / calls',`${number(p.proposed.developmentTokens)} / ${number(p.proposed.developmentCalls)}`],
   ['Protected completion tokens / calls',`${number(p.proposed.completionTokens)} / ${number(p.proposed.completionCalls)}`],['Protected assessment tokens / calls',`${number(p.proposed.assessmentTokens)} / ${number(p.proposed.assessmentCalls)}`],
   ['New cumulative spending ceiling',dollars(String(p.proposed.ceilingMicrousd))],['Maximum per-call exposure',dollars(String(p.proposed.perCallMicrousd))],['Execution window',`${number(p.proposed.durationSeconds/3600)} hours from approval, bounded by the original project expiration ${date(p.current.executionExpiresAt??null)}`]
  ].map(([label,value])=><tr key={label}><th className="py-2 pr-3 font-normal">{label}</th><td>{value}</td></tr>)}</tbody></table>
  <p className="mt-2">These are requested maximum limits, not estimated spending or guaranteed completion capacity. Expected incremental spending remains unknown. Protected resources cannot be used for ordinary repair. Proposal expires {date(p.expiresAt)}.</p>
  <details className="mt-3"><summary>Review exact authority and frozen scope</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(p,null,2)}</pre></details>
 </>);
 const reentry=p&&Array.isArray(p.evidence)?p.evidence.find((e:unknown)=>Boolean(e&&typeof e==='object'&&'parentAmendment' in e)) as {kind?:string;plan?:DeliveryPlan;nativePreflight?:{remainingTokens:number;requiredTokens:number;requiredCalls:number};restoredNativeRemaining?:number;parentAmendment?:{projectTokens:{current:number;proposed:number};root:{current:number;proposed:number};worker:{current:number;proposed:number}};currentDelegated?:{developmentTokens:number;packageTokens:number};resources?:{developmentTokens:number;packageTokens:number};ownerExceptionHandoff?:Array<{exception:{id:string;reason:string;detail:string}}>}|undefined:undefined;
 const parent=reentry?.parentAmendment;
 const plan=reentry?.kind==='native-parent-capacity-v1'?reentry.nativePreflight:undefined;
 const reviewPlan=reentry?.kind==='delegated-review-capacity-v1'?reentry.nativePreflight:undefined;
 const delivery=reviewPlan&&reentry?.plan?.version==='delivery-capacity-v2'?reentry.plan:undefined;
 const rows=p?[
  ...(delivery?[
   ['Organization spending ceiling',exactDollars(delivery.organizationCeilingMicrousd),exactDollars(delivery.organizationCeilingMicrousd)],
   ['Development package reservation ceiling',exactDollars(delivery.packageCurrentMicrousd),exactDollars(delivery.packageProposedMicrousd)],
   ['Composition token limit',number(delivery.composer.current),number(delivery.composer.proposed)],
   ['Independent review token limit',number(delivery.reviewer.current),number(delivery.reviewer.proposed)],
  ]:[]),
  ...(parent&&reentry?.currentDelegated&&reentry.resources?[
   ['Parent project token ceiling',number(parent.projectTokens.current),number(parent.projectTokens.proposed)],
   ['Project director token allocation',number(parent.root.current),number(parent.root.proposed)],
   ['Development worker allocation',number(parent.worker.current),number(parent.worker.proposed)],
   ['Delegated development token ceiling',number(reentry.currentDelegated.developmentTokens),number(reentry.resources.developmentTokens)],
   ['Package token ceiling',number(reentry.currentDelegated.packageTokens),number(reentry.resources.packageTokens)],
  ]:[]),
  ['Cumulative token ceiling',number(p.current.cumulativeTokens),number(p.proposed.cumulativeTokens)],
  ['Development token ceiling',number(p.current.developmentTokens),number(p.proposed.developmentTokens)],
  ['Development call ceiling (includes completion)',number(p.current.developmentCalls),number(p.proposed.developmentCalls)],
  ['Protected completion calls / tokens',`${number(p.current.completionCalls)} / ${number(p.current.completionTokens)}`,`${number(p.proposed.completionCalls)} / ${number(p.proposed.completionTokens)}`],
  ['Protected assessment calls / tokens',`${number(p.current.assessmentCalls)} / ${number(p.current.assessmentTokens)}`,`${number(p.proposed.assessmentCalls)} / ${number(p.proposed.assessmentTokens)}`],
  [delivery?'Development and assessment spending ceiling':'Cumulative dollar ceiling',parent?exactDollars(p.current.ceilingMicrousd):dollars(p.current.ceilingMicrousd),parent?exactDollars(p.proposed.ceilingMicrousd):dollars(p.proposed.ceilingMicrousd)],
  ['Execution expiration',date(p.current.expiresAt),p.renewal?.projectWindow?`${number((p.proposed.durationSeconds??0)/3600)} hours from authenticated commit, renewing the existing project, mission and delegated package deadline (was ${date(p.renewal.cutoffMs)}); no increased resource ceilings`:p.renewal?`Up to ${number((p.proposed.durationSeconds??0)/3600)} hours from authenticated commit, no later than ${date(p.renewal.cutoffMs)} (existing project window)`:p.proposed.durationSeconds?`${number(p.proposed.durationSeconds/3600)} hours from authenticated commit; exact expiration recorded at commit`:date(p.proposed.expiresAt)],
 ]:[];
 return modal(<>
  <p role="status" className="mt-2">{statuses[result.state]??result.state}</p>
  {p&&<>
   <p className="mt-3 break-all text-sm">Task: {p.binding.taskId}<br/>Project: {p.binding.projectId}<br/>Phase: {p.currentPhase}<br/>Checkpoint: {p.checkpointSha}</p>
   <p className="mt-2 text-sm">Completed: {p.completed.join(', ')||'None verified'}. Remaining: {p.remaining.join(', ')}.</p>
   {delivery&&parent?<section className="mt-3 text-sm">
    <p className="font-semibold">Finish the original game from its saved review. The deadline and organization spending ceiling stay the same.</p>
    <p className="mt-2">Allow up to {exactDollars(p.conservativeIncrementalMicrousd)} in further development and assessment spending, including up to {exactDollars(delivery.maximumNativeMicrousd)} for the coding runner. The package reserves {exactDollars(delivery.packageHeldMicrousd)} for past requests. Its ceiling overlaps the spending limit. Count each charge once.</p>
    <p className="mt-2">The director can use {number(delivery.directorTurns)} more decisions and {number(delivery.directorTokens)} tokens, worth up to {exactDollars(delivery.directorExposureAtCurrentRates)} at current rates. The organization already accounts for {exactDollars(delivery.organizationHeldMicrousd)}. Its existing {exactDollars(delivery.organizationCeilingMicrousd)} limit covers all stages.</p>
    <ul className="mt-2 list-disc space-y-1 pl-5">
     <li>Add {number(p.additions.nativeCalls)} coding calls for {number(delivery.nativeCalls)} available and {number(delivery.nativeTokens)} tokens. Plan for {number(delivery.initialReviewCalls)} initial review calls and up to {number(delivery.repairRounds)} repair rounds, each with {number(delivery.repairCallsPerRound)} coding calls and {number(delivery.visualCallsPerRound)} independent checks across {number(delivery.visualProfiles)} browser profiles.</li>
     <li>Protect separate budgets for development signoff and outcome assessment. Each includes composition, independent review, a revision and a recheck with up to {number(delivery.callsPerAssignment)} calls including routing and {number(delivery.assignmentTokens)} tokens per assignment.</li>
     <li>Resolve {number(delivery.openExceptions)} open exceptions using completed work as evidence. The full plan uses {number(delivery.slotsRequired)} of {number(delivery.missionSlots)} remaining mission slots. Failed decisions or additional repairs can exhaust these limits.</li>
     <li>Katie must pass acceptance on the exact preview. Production release still requires independent testing, release checks and live verification.</li>
    </ul>
   </section>:reviewPlan&&parent?<section className="mt-3 text-sm">
    <p className="font-semibold">Continue from the saved work for independent review, repair and final verification.</p>
    <p className="mt-2">The runner needs {number(reviewPlan.requiredCalls)} planned calls and {number(reviewPlan.requiredTokens)} tokens. Only {number(reviewPlan.remainingTokens)} development tokens are usable now.</p>
    <p className="mt-2">Add {number(p.additions.nativeCalls)} calls and {number(p.additions.tokens)} tokens, including room for follow-up checks. This raises available development capacity to {number(reentry?.restoredNativeRemaining)} tokens. The rows below show the same increase across linked limits. Count it once.</p>
    <p className="mt-2">The deadline, dollar limits and protected completion and assessment reserves stay the same. Each request is metered. Completion depends on the review findings.</p>
   </section>:plan&&parent?<section className="mt-3 text-sm">
    <p className="font-semibold">Restore {number(parent.projectTokens.proposed-parent.projectTokens.current)} shared project tokens and authorize one continuation from the saved work.</p>
    <p className="mt-2">Four management decisions used this allocation. The project and director limits cover the same tokens. All previous usage stays on the ledger.</p>
    <p className="mt-2">The {number(plan.requiredCalls)} planned calls require {number(plan.requiredTokens)} tokens. Available development capacity would rise from {number(plan.remainingTokens)} to {number(reentry?.restoredNativeRemaining)} tokens.</p>
    <p className="mt-2">{p.proposed.durationSeconds
      ? <>Renew the existing project, mission and delegated work for {number(p.proposed.durationSeconds/3600)} hours starting when you approve. </>
      : <>The deadline stays the same. </>}Dollar limits, call limits and protected reserves stay the same. Actual costs depend on usage.</p>
   </section>:<p className="mt-2 font-semibold">Confirmed shortages: {p.shortages.join(', ')}. Request: {number(p.additions.nativeCalls)} additional native calls and {number(p.additions.tokens)} additional cumulative tokens.</p>}
   <div className="mt-3 overflow-auto"><table className="w-full text-left text-sm"><thead><tr><th>Resource</th><th>Current authority</th><th>Proposed authority</th></tr></thead><tbody>{rows.map(([label,current,proposed])=><tr key={label}><th className="py-2 pr-3 font-normal">{label}</th><td className="pr-3">{current}</td><td>{proposed}</td></tr>)}</tbody></table></div>
   <p className="mt-2 text-sm">Remaining cumulative tokens: {number(p.current.cumulativeTokens-(p.current.accountEncumberedTokens??NaN))}. Remaining native calls outside completion: {number(p.current.developmentCalls-(p.current.developmentConsumedCalls??NaN)-p.current.completionCalls)}. Historical committed spending: {parent?exactDollars(p.current.committedMicrousd):dollars(p.current.committedMicrousd)}. Outstanding conservative exposure: {parent?exactDollars(p.current.outstandingMicrousd):dollars(p.current.outstandingMicrousd)}.</p>
   {p.conservativeIncrementalMicrousd===null&&p.knownEstimatedIncrementalMicrousd&&Boolean(p.unestimatedCostStages?.length)&&<p className="mt-2 text-sm">Known stages’ estimated spending: {dollars(p.knownEstimatedIncrementalMicrousd)}. Costs remain unestimated for: {p.unestimatedCostStages!.join(', ')}. This subtotal does not establish total completion funding; total completion cost remains unknown.</p>}
   {delivery?<p className="mt-2 text-sm">These are one-time limits. Actual spending depends on usage. Unused capacity creates no charge.</p>:parent?<p className="mt-2 text-sm">Maximum additional native spending is <strong>{exactDollars(p.conservativeIncrementalMicrousd)}</strong>. Actual spending depends on usage. The completion and assessment reserves remain protected.</p>:
   <p className="mt-2 text-sm">Estimated incremental API spending: {dollars(p.estimatedIncrementalMicrousd)}; conservative estimate: {dollars(p.conservativeIncrementalMicrousd)}. Expected spending is separate from the replacement cumulative dollar ceiling above. Estimates do not guarantee completion. Protected reserves remain unavailable for ordinary repair.</p>}
   {Boolean(reentry?.ownerExceptionHandoff?.length)&&<section className="mt-3 text-sm">
    <p className="font-semibold">Historical owner escalations included in this decision</p>
    <p>Return the exact listed resource and authority exceptions to the original Project Director. Each remains open until actual completed evidence supports its existing resolution command. This approval does not clear an exception, change scope, or add spending authority beyond the displayed limits.</p>
    <ul className="mt-2 list-disc space-y-2 pl-5">{reentry!.ownerExceptionHandoff!.map(({exception})=><li key={exception.id}><span className="break-all">{exception.id}</span> — {exception.reason}: {exception.detail}</li>)}</ul>
   </section>}
   <p className="mt-2 text-sm">Uncertainty: {p.uncertainties.join('; ')||'No additional uncertainty reported'}. Proposal expires: {date(p.expiresAt)}.</p>
   <details className="mt-3"><summary>Review frozen scope, acceptance and estimate evidence</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify({scope:p.scope,acceptance:p.acceptance,evidence:p.evidence,exactProposal:p},null,2)}</pre></details>
  </>}
 </>);
}
