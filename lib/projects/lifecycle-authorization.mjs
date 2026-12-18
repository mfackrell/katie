import {createHash} from 'node:crypto';
import {DELIVERY_PLAN_KIND,deliveryPlanProblems} from '../../scripts/benchmark/delivery-plan.mjs';

// Task 2B: proposals are evidence, never permission. Only the authenticated
// database transaction may turn a proposal into a spending amendment.
const canonical = value => JSON.stringify(value, (_key, item) => item &&
  typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
export const proposalDigest = value => createHash('sha256').update(canonical(value)).digest('hex');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const decimal = value => typeof value === 'string' && /^\d{1,18}(?:\.\d{1,12})?$/.test(value);
const scale = 10n ** 12n;
const money = value => { if (!decimal(value)) throw Error('Unknown monetary position');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(12, '0'));
};
const moneyText = value => {
  const fraction = (value % scale).toString().padStart(12, '0').replace(/0+$/, '');
  return (value / scale).toString() + (fraction ? '.' + fraction : '');
};
const add = (...values) => {
  if (!values.every(integer)) throw Error('Unknown resource position');
  const result = values.reduce((a, b) => a + b, 0);
  if (!integer(result)) throw Error('Resource position exceeds safe range');
  return result;
};

/**
 * current is a trusted, coherent database snapshot, never browser input.
 * A minimum-only shortage is disclosed as such; unknown estimates stay null.
 * This forecast-based proposal serves the benchmark arm only. An ordinary
 * developer task is authorized through a delivery plan (deliveryOffer below),
 * whose capacity guarantee the database computes for the whole remaining work.
 * guaranteedCompletion is computed from the assessment, never assumed.
 * The immutable snapshot hash also binds receipts, reservations, grants and WIP.
 */
export function proposeLifecycleAmendment({assessment, current, now}) {
  if (!integer(now) || assessment?.version !== 'lifecycle-capacity-v1' ||
      assessment.kind !== 'forecast_not_authorization') throw Error('Invalid capacity assessment');
  if (!assessment.shortages?.length) return {state:'not_required', proposal:null};
  const unknown = [...assessment.uncertainties];
  if (!current || !/^[a-f0-9]{64}$/.test(current.snapshotHash ?? '') ||
      !assessment.evidence?.source ||
      Object.entries(assessment.binding).some(([key, value]) => !value || current.binding?.[key] !== value) ||
      assessment.evidence.checkpointSha !== current.checkpointSha ||
      !integer(assessment.observedAt) || assessment.observedAt > now || now-assessment.observedAt > 60000)
    return {state:'evidence_required', proposal:null, reasons:['Unverified or stale task/checkpoint/accounting snapshot']};
  if (current.revoked || current.frozen || current.admissionDenial)
    return {state:'admission_denied', proposal:null, reasons:[current.admissionDenial ?? 'Existing authority revoked or account frozen']};
  const position = current.position;
  const numeric = ['cumulativeTokens','developmentTokens','developmentCalls',
    'completionTokens','completionCalls','assessmentTokens','accountEncumberedTokens',
    'developmentEncumberedTokens','developmentConsumedCalls'];
  if (!position || !numeric.every(key => integer(position[key])) ||
      !['committedMicrousd','outstandingMicrousd','ceilingMicrousd'].every(key => decimal(position[key])) ||
      !integer(position.expiresAt) || !integer(current.originalWindowSeconds) || !current.originalWindowSeconds)
    return {state:'evidence_required', proposal:null, reasons:['Current authorized position is incomplete']};
  const unused = current.expiredUnusedRenewal;
  if (unused && (unused.kind!=='expired-unused-ordinary-v1'||unused.approvalId!==current.approvalId||unused.checkpointSha!==current.checkpointSha||position.expiresAt>now||!integer(unused.cutoffMs)||(!unused.projectWindow&&unused.cutoffMs<=now)))
    return {state:'evidence_required',proposal:null,reasons:['Expired unused renewal evidence changed']};
  const d = assessment.dimensions;
  const shortage = key => {
    if (!assessment.shortages.includes(key)) return 0;
    const amount = d[key]?.shortfall ?? d[key]?.minimumShortfall;
    if (!integer(amount)) throw Error('Shortage amount is unknown: '+key);
    if (d[key].projectedRemaining === null) unknown.push(key+':minimum_only_amendment');
    return amount;
  };
  try {
    const requirement = key => {
      if (integer(d[key]?.projectedRemaining)) return d[key].projectedRemaining;
      if (assessment.shortages.includes(key)) {
        shortage(key); // Validate and disclose minimum-only requirements.
        if (!integer(d[key]?.minimumRemaining)) throw Error('Remaining requirement is unknown: '+key);
        return d[key].minimumRemaining;
      }
      return 0;
    };
    const completionTokens = unused ? position.completionTokens : Math.max(position.completionTokens, requirement('completionTokens'));
    const assessmentTokens = unused ? position.assessmentTokens : Math.max(position.assessmentTokens, requirement('assessmentTokens'));
    const completionCalls = unused ? position.completionCalls : Math.max(position.completionCalls, requirement('completionCalls'));
    const developmentTokens = unused ? position.developmentTokens : Math.max(position.developmentTokens,
      add(position.developmentEncumberedTokens,completionTokens,requirement('nativeTokens')));
    const developmentCalls = unused ? position.developmentCalls : Math.max(position.developmentCalls,
      add(position.developmentConsumedCalls,completionCalls,requirement('nativeCalls')));
    const assessmentCallAddition = unused ? 0 : shortage('assessmentCalls');
    const assessmentCalls = assessmentCallAddition ? add(position.assessmentCalls, assessmentCallAddition) : position.assessmentCalls;
    const cumulativeTokens = unused ? position.cumulativeTokens : Math.max(position.cumulativeTokens,
      add(position.accountEncumberedTokens,requirement('totalTokens')),
      add(position.accountEncumberedTokens,completionTokens,assessmentTokens,requirement('nativeTokens')));
    let ceiling = money(position.ceilingMicrousd);
    if (!unused && assessment.shortages.includes('money')) {
      const partial=d.money?.projectedRemaining===null&&decimal(d.money?.knownProjectedShortfall)&&money(d.money.knownProjectedShortfall)>0n;
      const estimate=partial?d.money.knownProjectedRemaining:d.money?.projectedRemaining;
      if (!decimal(estimate)) throw Error('Remaining monetary requirement is unknown');
      if(partial)unknown.push('monetary_amendment_covers_only_known_estimated_stages_not_total_completion_cost');
      const required = money(position.committedMicrousd)+money(position.outstandingMicrousd)+money(estimate);
      if (required > ceiling) ceiling = required;
    }
    const expired = position.expiresAt <= now;
    const renew = expired || assessment.shortages.includes('time');
    const seconds = d.time?.projectedRemaining;
    // A prior owner-selected window is an explicit proposed authorization window,
    // not a fabricated completion estimate. The unknown duration remains visible.
    const durationSeconds = unused ? current.originalWindowSeconds : renew ? Math.max(current.originalWindowSeconds, integer(seconds) ? seconds : 0) : null;
    if (unused) unknown.push(unused.projectWindow?'consolidated_owner_time_renewal_preserves_all_resource_ceilings':'expired_unused_renewal_preserves_all_resource_ceilings_and_existing_project_deadline');
    if (renew && !integer(seconds)) unknown.push('continuation_window_reuses_prior_owner_window_duration_estimate_unknown');
    if (assessment.shortages.includes('executionAuthority') && !expired && !current.grantRenewable)
      return {state:'admission_denied', proposal:null, reasons:['Execution authority is unavailable for a reason other than expiration']};
    const proposed = {cumulativeTokens,developmentTokens,developmentCalls,assessmentCalls,
      completionTokens,completionCalls,assessmentTokens,ceilingMicrousd:unused ? position.ceilingMicrousd : moneyText(ceiling),
      expiresAt:unused ? (unused.projectWindow?null:unused.cutoffMs) : renew ? null : position.expiresAt, durationSeconds,
      windowStartsAt:renew ? 'authenticated_commit' : 'unchanged'};
    const proposal = {version:'lifecycle-owner-proposal-v1',kind:'proposal_not_authorization',
      binding:assessment.binding,snapshotHash:current.snapshotHash,checkpointSha:current.checkpointSha,
      ...(unused?{renewal:unused}:{}),
      scope:current.scope,acceptance:current.acceptance,currentPhase:assessment.currentPhase,
      completed:assessment.stages.filter(s=>s.status==='completed').map(s=>s.stage),
      remaining:assessment.stages.filter(s=>!['completed','not_required'].includes(s.status)).map(s=>s.stage),
      current:position,proposed,
      additions:{tokens:cumulativeTokens-position.cumulativeTokens,nativeCalls:Math.max(0,developmentCalls-position.developmentCalls-(completionCalls-position.completionCalls)),
        developmentTokens:developmentTokens-position.developmentTokens,completionCalls:completionCalls-position.completionCalls,
        assessmentCalls:assessmentCallAddition,assessmentTokens:assessmentTokens-position.assessmentTokens},
      monetarySemantics:'ceilingMicrousd is a replacement cumulative maximum; estimatedIncrementalMicrousd is expected new spending, not added authority',
      estimatedIncrementalMicrousd:d.money?.expectedRemaining ?? null,
      conservativeIncrementalMicrousd:d.money?.projectedRemaining ?? null,
      knownEstimatedIncrementalMicrousd:d.money?.knownProjectedRemaining ?? null,
      unestimatedCostStages:d.money?.unestimatedStages ?? [],
      shortages:assessment.shortages,uncertainties:[...new Set(unknown)].sort(),
      evidence:assessment.stages.map(s=>({stage:s.stage,evidence:s.evidence,confidence:s.confidence})),
      // Computed, never assumed: this forecast-based proposal covers the remaining
      // lifecycle only when the forecast itself is a guarantee, every dimension is
      // fully projected and nothing is unknown. (A delivery plan's guarantee is
      // evaluated by the database capacity gate, not here.)
      guaranteedCompletion:assessment.methodology?.guaranteed===true&&unknown.length===0&&
        Object.values(d).every(dimension=>dimension.projectedRemaining!==null&&dimension.projectedRemaining!==undefined),
      expiresAt:current.proposalExpiresAt};
    if (!integer(proposal.expiresAt) || proposal.expiresAt <= now || !proposal.scope || !proposal.acceptance)
      throw Error('Proposal scope, acceptance or expiration unavailable');
    const immutable = structuredClone(proposal);
    const freeze = value => {if(value && typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};
    return {state:'awaiting_owner_approval',proposal:freeze({...immutable,id:proposalDigest(immutable)})};
  } catch(error) {
    return {state:'evidence_required',proposal:null,reasons:[error.message]};
  }
}

const HASH = /^[a-f0-9]{64}$/, SHA = /^[a-f0-9]{40}$/;

/**
 * Builds the exact owner-proposal payload the database accepts for a developer
 * task: identity, the delivery plan and the validity end, nothing else. Every
 * limit, amendment, ceiling, window and the completion guarantee are derived
 * by the database from the plan; the server never proposes them itself.
 */
export function deliveryOffer({snapshot, checkpoint, plan, expiresAt}) {
  const refuse = reason => { throw Error('DELIVERY_OFFER_REFUSED: '+reason); };
  if (snapshot?.authorityKind !== 'ordinary-developer') refuse('authority_kind');
  if (snapshot.revoked || snapshot.frozen) refuse('authority_revoked_or_frozen');
  const binding = snapshot.binding;
  if (!binding || !binding.taskId || !binding.projectId || !HASH.test(binding.scopeHash ?? '') || !HASH.test(snapshot.snapshotHash ?? '')) refuse('snapshot_binding');
  if (!checkpoint || checkpoint.taskId !== binding.taskId || !SHA.test(checkpoint.checkpointSha ?? '') ||
      (checkpoint.scopeHash ?? checkpoint.approvedScopeHash) !== binding.scopeHash) refuse('checkpoint_binding');
  if (plan?.kind !== DELIVERY_PLAN_KIND) refuse('plan_kind');
  const context = snapshot.deliveryContext;
  // The platform maxima are checked here only when the database reports all of them; it re-checks every one itself.
  const live = context?.platform;
  const platform = live && ['minDurationSeconds','maxDurationSeconds','maxReservationTokens','maxCalls','maxCumulativeTokens'].every(key => integer(live[key])) ? live : null;
  const problems = deliveryPlanProblems(plan, {prices:context?.prices ?? null, approvalModel:snapshot.model ?? null, platform,
    smartEstimateFloorSeconds:context?.organization?.smartEstimateFloorSeconds ?? 0});
  if (problems.length) refuse('plan_inconsistent:'+problems.join(','));
  if (plan.basis.checkpoint.runId !== (checkpoint.runId === undefined || checkpoint.runId === null ? '' : String(checkpoint.runId)) ||
      ![checkpoint.checkpointSha, checkpoint.completedCheckpointSha].includes(plan.basis.checkpoint.sourceCommit)) refuse('plan_checkpoint');
  if (!integer(expiresAt)) refuse('validity');
  const offer = {version:'lifecycle-owner-proposal-v1', kind:'proposal_not_authorization', binding:structuredClone(binding),
    snapshotHash:snapshot.snapshotHash, checkpointSha:checkpoint.checkpointSha, expiresAt, delivery:structuredClone(plan)};
  const freeze = value => {if(value && typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};
  return freeze(offer);
}

export function readableDollars(microusd) {
  if (microusd === null || microusd === undefined) return 'Unknown';
  const cents = (money(microusd) + 5000n*scale) / (10000n*scale);
  return '$'+(cents/100n).toString()+'.'+(cents%100n).toString().padStart(2,'0');
}
