'use client';
export type RecoveryProposal={state:'estimated';kind?:'bounded_execution_capacity';codingJobs?:number;dollarCeilingMicrousd?:number;scopeHash:string;used:number;authorized:number;expectedAdditional:number;upperAdditional:number;proposedCeiling:number;proposedMaxMissions:number;needsAuthorization:boolean;forecast:{rationale:string;totals:{lowerTokens:number;expectedTokens:number;upperTokens:number}}}|{state:'needs_specialist_estimate';reason:string;used:number;authorized:number};
export function DeveloperResourceCard({proposal,pending,error,onApprove}:{
 proposal:RecoveryProposal;pending:boolean;error:string|null;
 onApprove:(hash:string,ceiling:number,hours:48|72)=>void;
}){
 if(proposal.state!=='estimated')return <section aria-label="Developer resource assessment" className="rounded-xl border border-amber-700/40 p-4 text-sm"><strong>Developer Orchestrator needs additional specification assessment</strong><p>{proposal.reason}</p></section>;
 if(!proposal.needsAuthorization)return null;
 return <section aria-label="Developer resource approval" className="rounded-xl border p-4 text-sm space-y-2">
 <h3 className="font-semibold">Katie needs approval to recover this project</h3>
 <p>Previously accounted: {proposal.used.toLocaleString()} tokens. Current authorization: {proposal.authorized.toLocaleString()} tokens.</p>
 <p>{proposal.kind==='bounded_execution_capacity'?'Additional bounded execution capacity':'Estimated additional work'}: {proposal.expectedAdditional.toLocaleString()} tokens{proposal.kind==='bounded_execution_capacity'?'.':`; conservative upper estimate: ${proposal.upperAdditional.toLocaleString()} tokens.`}</p>
 <p>Proposed cumulative token ceiling: <strong>{proposal.proposedCeiling.toLocaleString()} tokens</strong>. {proposal.kind==='bounded_execution_capacity'?'This is a capacity limit, not a cost estimate or charge.':'This is an estimate, not a charge.'}</p>
 {proposal.kind==='bounded_execution_capacity'?<><p>{proposal.forecast.rationale}</p><p>The monetary ceiling remains ${(Number(proposal.dollarCeilingMicrousd)/1000000).toLocaleString()}, with at most {proposal.codingJobs} coding jobs. Prior token usage remains charged.</p></>:null}
 <p>Proposed mission limit: {proposal.proposedMaxMissions}. The saved work and historical charges will remain unchanged.</p>
 <p className="text-xs opacity-70">Independent specification review and coding approval are still required.</p>
 {error?<p role="alert">{error}</p>:null}
 <div className="flex gap-2 flex-wrap">
 <button type="button" disabled={pending} className="rounded-md border px-3 py-2" onClick={()=>onApprove(proposal.scopeHash,proposal.proposedCeiling,48)}>Authorize and renew 48 hours</button>
 <button type="button" disabled={pending} className="rounded-md border px-3 py-2" onClick={()=>onApprove(proposal.scopeHash,proposal.proposedCeiling,72)}>Authorize and renew 72 hours</button>
 </div>
 </section>;
}
