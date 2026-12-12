import { AsyncLocalStorage } from 'node:async_hooks';
import { estimatePreparedRequest, type FrozenPreparedRequest } from '@/lib/standalone-accounting/estimate';
import { getAccountingScope, nextStandaloneAttempt, runWithStandaloneActivity } from '@/lib/standalone-accounting/context';
import { createStandaloneLedger } from '@/lib/standalone-accounting/ledger';
import { loadStandalonePricing } from '@/lib/standalone-accounting/pricing-intake';
import type { PricingSnapshot } from '@/lib/standalone-accounting/pricing';
import type { LedgerAttempt } from '@/lib/standalone-accounting/types';
import type { LlmProvider, ChatGenerateParams } from '@/lib/providers/types';

type Candidate = { provider: LlmProvider; modelId: string };
export type QuotedEvaluationAdmission={requestHash:string;pricingVersion:string;reservedMicrousd:string;budgetRevision:number};
const preparation = new AsyncLocalStorage<{ prepared?: FrozenPreparedRequest; singleQuotedRequest?:QuotedEvaluationAdmission & {seen:boolean} }>();
export const isCapturingControlPlanePreparation = () => preparation.getStore() !== undefined;
/** An SDK-wrapped quote stop is expected only after its boundary captured data. */
export function isControlPlanePreparationOnly(error: unknown): boolean {
  if (!preparation.getStore()?.prepared) return false;
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const value = current as { code?: unknown; cause?: unknown };
    if (value.code === 'standalone_preparation_only') return true;
    current = value.cause;
  }
  return false;
}

/** Called at the serialized provider boundary, before admission or transmission.
 * A quote is not an attempt: it consumes no ordinal, reservation or provider call. */
export function captureControlPlanePreparation(prepared: FrozenPreparedRequest): void {
  const capture = preparation.getStore();
  if (!capture) return;
  if (capture.singleQuotedRequest) {
    const planned=capture.singleQuotedRequest;
    if (planned.seen || prepared.hash!==planned.requestHash) throw Object.assign(new Error('The evaluation attempted unplanned inference; no additional provider request was sent.'),
      {code:'standalone_evaluation_plan_mismatch',terminal:true});
    planned.seen=true;
    return;
  }
  capture.prepared = prepared;
  throw Object.assign(new Error('Preparation only; provider transmission prohibited.'), {
    code: 'standalone_preparation_only', terminal: true,
  });
}

export async function rankControlPlaneByActualCost(
  candidates: Candidate[], params: Omit<ChatGenerateParams, 'modelId'>,
  snapshot?: PricingSnapshot, activity?: string,
  onSavedAttempt?: (attempt: LedgerAttempt) => void,
): Promise<Candidate[]> {
  // Developer Orchestrator retains its existing selection and accounting.
  const scope = getAccountingScope();
  if (scope?.kind !== 'standalone') return candidates;
  const fixedRoutingJudge = activity?.startsWith('control_plane_routing-rerank_judge_') === true ||
    activity === 'control_plane_routing-rerank_recovery';
  if (activity && !snapshot) {
    const ledger = createStandaloneLedger();
    // A prior provider may have become unhealthy before a durable resume.
    // Only an already-settled, verified nonbillable rejection may be stepped
    // past. Never skip an approved, paused, dispatched, uncertain, or successful
    // attempt: those must retain their exact provider/payload and replay gate.
    const maxRejectedReplays = 32;
    for (let skipped = 0; skipped <= maxRejectedReplays; skipped++) {
      const saved = await ledger.lookupAttempt(scope.context.userId, scope.context.requestId, `${activity}:${scope.counter.get(activity) ?? 0}`);
      if (!saved) break;
      const candidate = candidates.find(c => c.provider.name === saved.provider && c.modelId === saved.model);
      if (candidate) {
        // Do not select a new economical model over approved or completed work.
        // Transport replays the saved response or dispatches its exact preparation.
        // The parser can bind evidence to this same immutable input without
        // issuing a second lookup or rebuilding historical evidence.
        onSavedAttempt?.(saved);
        return [candidate, ...candidates.filter(c => c !== candidate)];
      }
      // This lane already used its sole selection attempt. If its original
      // model is now unavailable, retain that attempt (including uncertainty)
      // and let the other original judges decide; never replace it at a new
      // ordinal, even after a verified zero-cost provider rejection.
      if (fixedRoutingJudge) return [];
      const verifiedNonbillableRejection = saved.state === 'settled' &&
        saved.actual_microusd === '0' &&
        saved.usage?.nonbillableRejected === true &&
        saved.evidence?.kind === 'provider_rejection' &&
        saved.evidence?.rejectionReason === 'insufficient_prepaid_balance' &&
        saved.evidence?.httpStatus === 400 &&
        saved.response_checkpoint?.status === 400;
      // A complete or merely in-flight helper cannot be reassigned to another
      // model: it could discard a saved answer or duplicate a live transmission.
      // An explicitly uncertain attempt may safely try a *different* qualified
      // provider in a NEW ordinal without retransmitting its original request.
      if (!verifiedNonbillableRejection && saved.state !== 'uncertain') {
        throw Object.assign(new Error('The saved control-plane provider/model is no longer available for exact resume.'),
          {code:'standalone_saved_helper_unavailable',terminal:true});
      }
      if (skipped === maxRejectedReplays)
        throw Object.assign(new Error('Saved helper replay exceeds bounded recovery window.'), {code:'standalone_saved_helper_unavailable',terminal:true});
      // Keep the old saved attempt and its financial/technical evidence intact.
      // Use a distinct ordinal for the next capability-qualified candidate.
      runWithStandaloneActivity(activity, () => nextStandaloneAttempt());
    }
  }
  // A fixed independent judge has no competing candidate to price-rank.
  // The saved-attempt/replay checks above still run; its actual provider call
  // still freezes, prices and admits the exact payload at the paid boundary.
  if (candidates.length < 2 && fixedRoutingJudge) return candidates;
  const pricing = snapshot ?? await loadStandalonePricing(createStandaloneLedger());
  const priced: Array<{candidate: Candidate; cost: bigint; index: number}> = [];
  const unpriced: Candidate[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const capture: {prepared?: FrozenPreparedRequest} = {};
    try {
      await preparation.run(capture, () => candidate.provider.generate({...params, modelId: candidate.modelId}));
    } catch {
      // SDKs wrap the terminal sentinel. Only the captured boundary payload is
      // evidence of successful preparation; no fallback or paid probe is used.
      if (!capture.prepared) continue;
    }
    const prepared = capture.prepared;
    if (!prepared || prepared.provider !== candidate.provider.name || prepared.model !== candidate.modelId) { unpriced.push(candidate); continue; }
    const quote = estimatePreparedRequest(prepared, pricing);
    if (quote.status !== 'estimated' || quote.reservationMicrousd === null) { unpriced.push(candidate); continue; }
    priced.push({candidate, cost: BigInt(quote.reservationMicrousd), index});
  }
  // All candidates already satisfy the same strict decision-task capability
  // contract. Actual input, adapter instructions and finite output are priced;
  // curated order is only a tie breaker. Normal admission still guards dispatch.
  // Prices can guide preference, but cannot eliminate a quality-qualified model.
  return [...priced.sort((a,b) => a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : a.index-b.index).map(x => x.candidate), ...unpriced];
}

/** No transmission, reservation, attempt ordinal, or receipt is created. */
export async function quoteSerializedRoutingRequest(provider: LlmProvider, params: ChatGenerateParams, pricing?: PricingSnapshot) {
  if (getAccountingScope()?.kind !== 'standalone') return null;
  const capture: {prepared?: FrozenPreparedRequest} = {};
  try { await preparation.run(capture, () => provider.generate({...params,
    // Preparation must not persist a candidate as the executed provider audit.
    onProviderSystemPrepared: undefined, providerPayloadCaptureTrace: undefined,
  })); }
  catch { /* Adapters may wrap the preparation sentinel. */ }
  const request = capture.prepared;
  if (!request || request.provider !== provider.name || request.model !== params.modelId) return null;
  const quote = estimatePreparedRequest(request,pricing);
  return {request_hash: request.hash, endpoint: request.endpoint, ...quote};
}

/** Offline, explicitly bounded evaluation only. Existing serialized-boundary
 * interception enforces one already-quoted payload before the attempt ordinal
 * or any provider transmission. Ordinary routing/accounting is unchanged. */
export async function executeSingleQuotedEvaluationRequest<T>(expected:QuotedEvaluationAdmission,operation:()=>Promise<T>):Promise<T> {
  if(getAccountingScope()?.kind!=="standalone"||!/^[a-f0-9]{64}$/.test(expected.requestHash)||!expected.pricingVersion||
    !/^\d+$/.test(expected.reservedMicrousd)||!Number.isSafeInteger(expected.budgetRevision))throw new Error("A quoted evaluation requires an authenticated standalone workflow");
  const gate={...expected,seen:false};
  const result=await preparation.run({singleQuotedRequest:gate},operation);
  if(!gate.seen)throw new Error("The evaluation did not execute its quoted provider request");
  return result;
}

/** Executed by the existing transport immediately after its atomic admission,
 * before claimDispatch/network. It closes price/config TOCTOU for this bounded
 * experiment without changing any ordinary conversation spending policy. */
export function assertQuotedEvaluationAdmission(actual:QuotedEvaluationAdmission):void {
  const expected=preparation.getStore()?.singleQuotedRequest;if(!expected)return;
  if(!expected.seen||actual.requestHash!==expected.requestHash||actual.pricingVersion!==expected.pricingVersion||
    actual.budgetRevision!==expected.budgetRevision||!/^\d+$/.test(actual.reservedMicrousd)||BigInt(actual.reservedMicrousd)>BigInt(expected.reservedMicrousd))
    throw Object.assign(new Error("The evaluation's price, payload or authorization revision changed before transmission; no provider call was sent."),{code:"standalone_evaluation_admission_changed",terminal:true});
}
