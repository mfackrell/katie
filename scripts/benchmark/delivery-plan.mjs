import {createHash} from 'node:crypto';

// General remaining-work estimator for a native development task.
//
// deliveryPlan(...) is a pure function: it reads no clock, no environment and
// no file. The same inputs always produce the byte-identical delivery-plan-v1
// object. Every prior, margin and minimum comes from the delivery policy
// (config/delivery-policy.json) whose digest the plan carries; observations of
// the task itself override the priors. The plan is a proposal of bounds, never
// an authorization: only the database turns an approved plan into authority.

export const DELIVERY_PLAN_KIND = 'delivery-plan-v1';
export const DELIVERY_POLICY_VERSION = 'delivery-policy-v1';
export const NATIVE_PHASES = Object.freeze(['implementation', 'repair', 'review', 'final_review']);
export const NEXT_ACTIONS = Object.freeze(['implementation', 'verification', 'review', 'final-review', 'repair', 'complete']);
export const PRICED_ROLES = Object.freeze(['native', 'completion', 'management', 'assessment']);
export const RELEASE_TARGETS = Object.freeze(['production', 'preview']);

export class DeliveryPlanError extends Error {
  constructor(reason, detail = null) {
    super('DELIVERY_PLAN_UNAVAILABLE: ' + reason + (detail ? ' ' + JSON.stringify(detail) : ''));
    this.name = 'DeliveryPlanError';
    this.reason = reason;
    this.detail = detail;
  }
}

const fail = (reason, detail = null) => { throw new DeliveryPlanError(reason, detail); };
const isInt = value => Number.isSafeInteger(value) && value >= 0;
const isMoney = value => typeof value === 'string' && /^[0-9]{1,15}$/.test(value);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const MILLION = 1000000n;

const canonical = value => JSON.stringify(value, (_key, item) => isObject(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const ceilDiv = (amount, divisor) => (amount === 0 ? 0 : Math.floor((amount - 1) / divisor) + 1);
const safe = (value, field) => { if (!isInt(value)) fail('input_invalid', {field, reason: 'range'}); return value; };
const times = (a, b, field) => safe(a * b, field);
const percent = (value, share, field = 'margin') => ceilDiv(times(value, share, field), 100);
const count = (value, field, fallback = 0) => {
  if (value === undefined || value === null) return fallback;
  if (!isInt(value)) fail('input_invalid', {field});
  return value;
};
const ceilBig = (amount, divisor) => (amount + divisor - 1n) / divisor;

// ---------------------------------------------------------------- policy ----

const POLICY_SHAPE = {
  version: 'version',
  proposal: {validitySeconds: 'positive'},
  platform: {
    maxCumulativeTokens: 'positive', maxCalls: 'positive', minDurationSeconds: 'positive',
    maxDurationSeconds: 'positive', maxReservationTokens: 'positive', maxLedgerMicrousdPerMillion: 'money',
    organizationCeilingCapMicrousd: 'money', proposalValiditySeconds: {min: 'positive', max: 'positive'},
  },
  native: {
    margins: {callsPercent: 'margin', reservationPercent: 'margin'},
    reservation: {
      baseTokens: 'positive', perChangedLineTokens: 'integer', perContractStepTokens: 'integer',
      perAllowedPathTokens: 'integer', growthPerCallTokens: 'integer',
    },
    phases: {
      implementation: {baseCalls: 'positive', perAllowedPathCalls: 'integer', perScenarioCalls: 'integer', minimumCalls: 'positive'},
      repair: {baseCalls: 'positive', perKnownDefectCalls: 'integer', perChangedFileCalls: 'integer', minimumCalls: 'positive'},
      review: {baseCalls: 'positive', changedFilesPerCall: 'positive', minimumCalls: 'positive'},
      final_review: {baseCalls: 'positive', changedFilesPerCall: 'positive', minimumCalls: 'positive'},
    },
    rounds: {
      defectsPerRepairRound: 'positive', maxExpectedRepairs: 'positive', unstructuredFailureDefects: 'positive',
      expectedRepairsAfterImplementation: 'integer', contingencyRepairs: 'integer',
    },
    expected: {tokensPerCall: 'positive'},
    run: {
      timeoutSeconds: 'positive', secondsPerCall: 'positive', verificationBaseSeconds: 'integer',
      verificationSecondsPerScenarioProfile: 'integer', verificationSecondsPerModelScenario: 'integer',
    },
    dispatches: {contingency: 'integer', maximum: 'positive'},
  },
  stages: {
    completion: {
      assignments: 'positive', revisionAssignments: 'integer', callsPerAssignment: 'positive',
      retryCallsPerAssignment: 'integer', tokensPerCall: 'positive', expectedTokensPerCall: 'positive',
      marginPercent: 'margin', secondsPerCall: 'positive',
    },
    management: {
      baseTurns: 'integer', exceptionsPerTurn: 'positive', contingencyPercent: 'integer',
      minimumContingencyTurns: 'integer', tokensPerTurn: 'positive', expectedTokensPerTurn: 'positive',
      callsPerTurn: 'positive', unpaidTurnSlotsPercent: 'integer', secondsPerTurn: 'positive',
    },
    assessment: {
      assignments: 'positive', revisionAssignments: 'integer', callsPerAssignment: 'positive',
      retryCallsPerAssignment: 'integer', tokensPerCall: 'positive', expectedTokensPerCall: 'positive',
      marginPercent: 'margin', missionSlots: 'positive', secondsPerCall: 'positive',
    },
    delivery: {seconds: 'integer'},
    release: {target: 'target', seconds: 'integer'},
  },
  window: {minimumSeconds: 'positive', contingencyPercent: 'integer'},
  upkeep: {
    proposalRetrySeconds: 'positive', proposalRetryMaxSeconds: 'positive', lostDispatchSeconds: 'positive', preparationRetrySeconds: 'positive',
    handoffValiditySeconds: 'positive', maxActionsPerPass: 'positive', maxCandidatesPerPass: 'positive',
  },
};

const POLICY_LEAF = {
  version: value => value === DELIVERY_POLICY_VERSION,
  integer: isInt,
  positive: value => isInt(value) && value > 0,
  margin: value => isInt(value) && value >= 100 && value <= 1000,
  money: isMoney,
  target: value => RELEASE_TARGETS.includes(value),
};

function policyLeaves(shape, prefix = '') {
  return Object.entries(shape).flatMap(([key, kind]) => typeof kind === 'string'
    ? [[prefix + key, kind]] : policyLeaves(kind, prefix + key + '.'));
}

/** Every documented key of the delivery policy, as dotted paths. */
export const DELIVERY_POLICY_KEYS = Object.freeze(policyLeaves(POLICY_SHAPE).map(([path]) => path));

/** Validates the policy strictly (unknown or undocumented keys are refused) and returns it. */
export function assertDeliveryPolicy(policy) {
  if (!isObject(policy)) fail('policy_invalid', {field: 'policy'});
  const walk = (shape, value, prefix) => {
    if (!isObject(value)) fail('policy_invalid', {field: prefix.slice(0, -1)});
    const allowed = Object.keys(shape).concat(prefix ? [] : ['documentation']);
    for (const key of Object.keys(value)) if (!allowed.includes(key)) fail('policy_invalid', {field: prefix + key, reason: 'unknown'});
    for (const [key, kind] of Object.entries(shape)) {
      if (typeof kind !== 'string') walk(kind, value[key], prefix + key + '.');
      else if (!POLICY_LEAF[kind](value[key])) fail('policy_invalid', {field: prefix + key});
    }
  };
  walk(POLICY_SHAPE, policy, '');
  const documentation = policy.documentation;
  if (!isObject(documentation)) fail('policy_invalid', {field: 'documentation'});
  for (const path of DELIVERY_POLICY_KEYS) {
    if (typeof documentation[path] !== 'string' || documentation[path].length < 20) fail('policy_invalid', {field: 'documentation.' + path});
  }
  for (const path of Object.keys(documentation)) {
    if (!DELIVERY_POLICY_KEYS.includes(path)) fail('policy_invalid', {field: 'documentation.' + path, reason: 'unknown'});
  }
  const validity = policy.platform.proposalValiditySeconds;
  if (validity.min > validity.max || policy.proposal.validitySeconds < validity.min || policy.proposal.validitySeconds > validity.max)
    fail('policy_invalid', {field: 'proposal.validitySeconds'});
  if (policy.native.run.timeoutSeconds < 60 || policy.native.dispatches.maximum > 50) fail('policy_invalid', {field: 'native.run'});
  if (policy.platform.minDurationSeconds > policy.platform.maxDurationSeconds) fail('policy_invalid', {field: 'platform.maxDurationSeconds'});
  // A dispatch may be called lost only after its signed handoff can no longer start a run.
  if (policy.upkeep.lostDispatchSeconds <= policy.upkeep.handoffValiditySeconds) fail('policy_invalid', {field: 'upkeep.lostDispatchSeconds'});
  if (policy.upkeep.proposalRetryMaxSeconds < policy.upkeep.proposalRetrySeconds) fail('policy_invalid', {field: 'upkeep.proposalRetryMaxSeconds'});
  return policy;
}

/** sha256 of the canonical (key-sorted) policy JSON; binds a plan to the policy it was built with. */
export function deliveryPolicyDigest(policy) {
  return createHash('sha256').update(canonical(assertDeliveryPolicy(policy))).digest('hex');
}

/** Proposal validity end for an offer made at `now` (epoch ms), clamped into the range the database accepts. */
export function proposalValidUntil({now, policy, platform = null}) {
  assertDeliveryPolicy(policy);
  if (!isInt(now)) fail('input_invalid', {field: 'now'});
  const range = platform?.proposalValiditySeconds ?? policy.platform.proposalValiditySeconds;
  if (!isObject(range) || !isInt(range.min) || !isInt(range.max) || range.min > range.max) fail('input_invalid', {field: 'platform.proposalValiditySeconds'});
  // Stay strictly inside the accepted range: the database compares against its own, later, clock.
  const seconds = Math.min(Math.max(policy.proposal.validitySeconds, range.min + 3600), range.max - 3600);
  if (seconds < range.min || seconds > range.max) fail('input_invalid', {field: 'platform.proposalValiditySeconds'});
  return safe(now + seconds * 1000, 'expiresAt');
}

// ---------------------------------------------------------------- inputs ----

const PLATFORM_INTEGERS = ['maxCumulativeTokens', 'maxCalls', 'minDurationSeconds', 'maxDurationSeconds', 'maxReservationTokens'];
const PLATFORM_MONEY = ['maxLedgerMicrousdPerMillion', 'organizationCeilingCapMicrousd'];

function platformLimits(snapshot, policy) {
  const live = snapshot?.deliveryContext?.platform;
  if (live !== undefined && live !== null && !isObject(live)) fail('input_invalid', {field: 'deliveryContext.platform'});
  const read = key => (live && live[key] !== undefined ? live[key] : policy.platform[key]);
  const platform = {};
  for (const key of PLATFORM_INTEGERS) {
    platform[key] = read(key);
    if (!isInt(platform[key]) || platform[key] === 0) fail('input_invalid', {field: 'platform.' + key});
  }
  for (const key of PLATFORM_MONEY) {
    platform[key] = read(key);
    if (!isMoney(platform[key])) fail('input_invalid', {field: 'platform.' + key});
  }
  // The project token allowance shares the cumulative-token maximum unless the database reports its own.
  platform.maxProjectTokens = live && live.maxProjectTokens !== undefined ? live.maxProjectTokens : platform.maxCumulativeTokens;
  if (!isInt(platform.maxProjectTokens) || platform.maxProjectTokens === 0) fail('input_invalid', {field: 'platform.maxProjectTokens'});
  // The database may state a lower bound on dispatches than the policy; the lower one wins.
  platform.maxDispatches = live && live.maxDispatches !== undefined ? live.maxDispatches : policy.native.dispatches.maximum;
  if (!isInt(platform.maxDispatches) || platform.maxDispatches === 0) fail('input_invalid', {field: 'platform.maxDispatches'});
  // The allowance the scheduler gives every management mission, whatever a plan says: a turn cap below it bounds nothing.
  platform.managementMissionTokens = live && live.managementMissionTokens !== undefined ? live.managementMissionTokens : 0;
  if (!isInt(platform.managementMissionTokens)) fail('input_invalid', {field: 'platform.managementMissionTokens'});
  return platform;
}

function priceTable(prices, approvalModel, platform, usedRoles) {
  if (!isObject(prices)) fail('prices_unavailable', {field: 'prices'});
  const table = {};
  for (const role of PRICED_ROLES) {
    const row = prices[role];
    // A role the plan never charges needs no price; a role it charges must have a verified one.
    if ((row === null || row === undefined) && !usedRoles.includes(role)) { table[role] = null; continue; }
    if (!isObject(row) || !isObject(row.expected) || !isObject(row.maximum)) fail('prices_unavailable', {role});
    for (const key of ['inputMicrousdPerMillion', 'outputMicrousdPerMillion', 'ledgerMicrousdPerMillion'])
      if (!isMoney(row.expected[key])) fail('prices_unavailable', {role, field: 'expected.' + key});
    if (!isMoney(row.maximum.ledgerMicrousdPerMillion)) fail('prices_unavailable', {role, field: 'maximum.ledgerMicrousdPerMillion'});
    if (typeof row.expected.model !== 'string' || !row.expected.model || typeof row.maximum.model !== 'string' || !row.maximum.model)
      fail('prices_unavailable', {role, field: 'model'});
    table[role] = {
      input: BigInt(row.expected.inputMicrousdPerMillion), output: BigInt(row.expected.outputMicrousdPerMillion),
      ledger: BigInt(row.expected.ledgerMicrousdPerMillion), maximum: BigInt(row.maximum.ledgerMicrousdPerMillion),
    };
    if (table[role].ledger === 0n || table[role].maximum === 0n) fail('prices_unavailable', {role, reason: 'zero'});
    // The ledger charges the dearer of a model's two prices.
    if (table[role].ledger < table[role].input || table[role].ledger < table[role].output)
      fail('prices_unavailable', {role, reason: 'inconsistent'});
  }
  const native = prices.native.expected;
  const names = [native.model, (native.provider ?? '') + ':' + native.model];
  if (!names.includes(approvalModel)) fail('prices_unavailable', {role: 'native', reason: 'model_differs_from_approval'});
  if (table.native.maximum > BigInt(platform.maxLedgerMicrousdPerMillion))
    fail('price_above_platform_maximum', {role: 'native'});
  return table;
}

function nextActionOf(checkpoint) {
  const last = checkpoint?.lastCompleted;
  const adaptive = last?.adaptiveRepair?.version === 2 ? last.adaptiveRepair : null;
  if (adaptive?.nextAction !== undefined && adaptive?.nextAction !== null) {
    if (!NEXT_ACTIONS.includes(adaptive.nextAction)) fail('checkpoint_invalid', {field: 'nextAction'});
    return adaptive.nextAction;
  }
  // Same derivation as the native lifecycle uses for records without an explicit next action.
  if (!['repair', 'review', 'final-review'].includes(checkpoint?.phase)) return 'implementation';
  return last?.verification?.pending ? 'verification' : checkpoint.phase;
}

function verificationOf(checkpoint, policy) {
  const stored = checkpoint?.lastCompleted?.verification;
  if (!isObject(stored)) return {passed: false, failedStages: [], failures: 0, known: false};
  if (stored.passed === true) return {passed: true, failedStages: [], failures: 0, known: true};
  if (Array.isArray(stored.stages)) {
    const failed = stored.stages.filter(stage => isObject(stage) && stage.status === 'failed' && typeof stage.id === 'string');
    const failures = failed.reduce((sum, stage) => sum + Math.max(1, Array.isArray(stage.failures) ? stage.failures.length : count(stage.failures, 'verification.failures')), 0);
    if (failed.length) return {passed: false, failedStages: failed.map(stage => stage.id.slice(0, 64)).sort(), failures: safe(failures, 'verification.failures'), known: true};
  }
  if (Array.isArray(stored.failedStages) && stored.failedStages.length && stored.failedStages.every(id => typeof id === 'string')) {
    const stages = stored.failedStages.map(id => id.slice(0, 64)).sort();
    return {passed: false, failedStages: stages, failures: Math.max(stages.length, count(stored.failures, 'verification.failures')), known: true};
  }
  // A failed result that does not list its failures (older fail-fast verifier).
  return {passed: false, failedStages: ['unstructured'], failures: policy.native.rounds.unstructuredFailureDefects, known: true};
}

function scopeOf(scope) {
  const source = isObject(scope) ? scope : {};
  const contract = isObject(source.contract) ? source.contract : {};
  const allowedPaths = Array.isArray(source.allowedPaths) ? source.allowedPaths.length : count(source.allowedPaths, 'scope.allowedPaths');
  const target = source.releaseTarget;
  if (target !== undefined && target !== null && !RELEASE_TARGETS.includes(target)) fail('input_invalid', {field: 'scope.releaseTarget'});
  return {
    allowedPaths,
    changedFiles: count(source.changedFiles, 'scope.changedFiles'),
    changedLines: count(source.changedLines, 'scope.changedLines'),
    contract: {
      scenarios: count(contract.scenarios, 'scope.contract.scenarios'), steps: count(contract.steps, 'scope.contract.steps'),
      modelScenarios: count(contract.modelScenarios, 'scope.contract.modelScenarios'),
      profiles: count(contract.profiles, 'scope.contract.profiles'), requirements: count(contract.requirements, 'scope.contract.requirements'),
    },
    releaseTarget: target ?? null,
  };
}

const STAGE_PHASE = {
  implementation: 'implementation', repair: 'repair', initial_review: 'review', review: 'review',
  final_review: 'final_review', 'final-review': 'final_review',
};

function historyOf(history) {
  const source = isObject(history) ? history : {};
  const group = (value, keys, field) => {
    const row = isObject(value) ? value : {};
    return Object.fromEntries(keys.map(key => [key, count(row[key], field + '.' + key)]));
  };
  const native = group(source.native, ['calls', 'reservedTokens', 'actualTokens', 'peakReservedTokens', 'inputTokens', 'outputTokens'], 'history.native');
  const runs = (Array.isArray(source.native?.runs) ? source.native.runs : [])
    .map(run => group(run, ['calls', 'reservedTokens', 'actualTokens', 'peakReservedTokens'], 'history.native.runs'))
    .filter(run => run.calls > 0);
  const phases = Object.fromEntries(NATIVE_PHASES.map(phase => [phase, {instances: 0, unfinished: 0, calls: 0, maxCalls: 0, seconds: 0}]));
  for (const item of Array.isArray(source.phases) ? source.phases : []) {
    const phase = STAGE_PHASE[item?.stage];
    if (!phase || !isInt(item.calls) || item.calls === 0) continue;
    const seconds = Number.isFinite(item.seconds) && item.seconds > 0 ? Math.ceil(item.seconds) : 0;
    phases[phase].instances += 1;
    // The host marks a writing phase that committed nothing.
    if (item.completed === false) phases[phase].unfinished += 1;
    phases[phase].calls = safe(phases[phase].calls + item.calls, 'history.phases.calls');
    phases[phase].maxCalls = Math.max(phases[phase].maxCalls, item.calls);
    phases[phase].seconds = safe(phases[phase].seconds + seconds, 'history.phases.seconds');
  }
  return {
    native, runs, phases,
    management: group(source.management, ['missions', 'calls', 'reservedTokens', 'actualTokens', 'peakMissionTokens'], 'history.management'),
    completion: group(source.completion, ['calls', 'reservedTokens', 'actualTokens', 'peakCallReservedTokens'], 'history.completion'),
    assessment: group(source.assessment, ['calls', 'reservedTokens', 'actualTokens', 'peakCallReservedTokens'], 'history.assessment'),
  };
}

const ACCOUNT_LIMITS = ['developmentTokens', 'completionTokens', 'completionCalls', 'assessmentTokens', 'assessmentCalls'];

// What the developer account and the project have already consumed or reserved, as the database reports it.
function accountOf(snapshot, observed, organization) {
  const live = snapshot?.deliveryContext?.account;
  if (live !== undefined && live !== null && !isObject(live)) fail('input_invalid', {field: 'deliveryContext.account'});
  const limits = isObject(live?.limits) ? live.limits : {};
  const project = snapshot?.deliveryContext?.project ?? organization?.project;
  return {
    spentTokens: count(live?.spentTokens, 'account.spentTokens'),
    heldTokens: count(live?.heldTokens, 'account.heldTokens'),
    // Calls and tokens of the development mission; the settled history stands in where the database does not report them.
    missionCalls: count(live?.missionCalls, 'account.missionCalls', observed.native.calls + observed.completion.calls),
    missionTokens: count(live?.missionTokens, 'account.missionTokens', observed.native.reservedTokens + observed.completion.reservedTokens),
    limits: Object.fromEntries(ACCOUNT_LIMITS.map(key => [key, count(limits[key], 'account.limits.' + key)])),
    projectUsedTokens: count(project?.usedTokens, 'project.usedTokens'),
  };
}

function organizationOf(organization) {
  if (organization === undefined || organization === null) return null;
  if (!isObject(organization)) fail('input_invalid', {field: 'organization'});
  const held = organization.authority?.heldExposureMicrousd;
  if (held !== undefined && held !== null && !isMoney(held)) fail('input_invalid', {field: 'organization.authority.heldExposureMicrousd'});
  const contracts = Array.isArray(organization.contracts) ? organization.contracts : [];
  return {
    heldExposure: held ? BigInt(held) : 0n,
    completionContracts: contracts.filter(contract => isObject(contract) && typeof contract.role === 'string' && contract.role !== 'development').length,
    unresolved: count(organization.exceptions?.unresolved, 'organization.exceptions.unresolved'),
    requiringManagement: count(organization.exceptions?.requiringManagement, 'organization.exceptions.requiringManagement'),
    smartFloorSeconds: count(organization.smartEstimateFloorSeconds, 'organization.smartEstimateFloorSeconds'),
  };
}

// ------------------------------------------------------------- estimator ----

// Peak reservation of one call and how it grows with every further call of a phase. The policy's prior stays beside an
// observed one: see phaseEstimate.
function reservationModel(observed, scope, policy) {
  const rule = policy.native.reservation;
  const base = rule.baseTokens + times(rule.perChangedLineTokens, scope.changedLines, 'scope.changedLines') +
    times(rule.perContractStepTokens, scope.contract.steps, 'scope.contract.steps') +
    times(rule.perAllowedPathTokens, scope.allowedPaths, 'scope.allowedPaths');
  const prior = {peak: safe(base, 'reservation'), growth: rule.growthPerCallTokens, callsAtPeak: 1};
  const peak = observed.native.peakReservedTokens;
  if (peak > 0) {
    const run = observed.runs.reduce((best, item) => (!best || item.peakReservedTokens > best.peakReservedTokens ||
      (item.peakReservedTokens === best.peakReservedTokens && item.calls > best.calls) ? item : best), null)
      ?? {calls: observed.native.calls, reservedTokens: observed.native.reservedTokens, peakReservedTokens: peak};
    const calls = Math.max(1, run.calls);
    const runPeak = Math.max(run.peakReservedTokens, 1);
    // Linear growth from the first to the peak call: average = (first + peak) / 2.
    const above = times(runPeak, calls, 'history.native.runs') - run.reservedTokens;
    const growth = calls >= 2 ? (above > 0 ? Math.floor((2 * above) / (calls * (calls - 1))) : 0) : rule.growthPerCallTokens;
    return {source: 'observed', peak, growth, callsAtPeak: calls, prior};
  }
  return {source: 'prior', ...prior, prior};
}

function priorCalls(phase, scope, knownDefects, policy) {
  const prior = policy.native.phases[phase];
  const files = Math.max(scope.changedFiles, scope.allowedPaths);
  if (phase === 'implementation')
    return prior.baseCalls + times(prior.perAllowedPathCalls, scope.allowedPaths, 'scope.allowedPaths') + times(prior.perScenarioCalls, scope.contract.scenarios, 'scope.contract.scenarios');
  if (phase === 'repair')
    return prior.baseCalls + prior.perKnownDefectCalls * Math.min(knownDefects, policy.native.rounds.defectsPerRepairRound) + times(prior.perChangedFileCalls, files, 'scope.changedFiles');
  return prior.baseCalls + ceilDiv(files, prior.changedFilesPerCall);
}

const KINDRED = {implementation: 'repair', repair: 'implementation', review: 'final_review', final_review: 'review'};

// What was observed raises the caps of a phase above the policy's priors and never lowers them. A run that stopped early
// shows what it used, not what the work needs: sized from it, the next round would have even less room to do the work.
function phaseEstimate(phase, context) {
  const {observed, scope, knownDefects, policy, platform, reservation} = context;
  const own = observed.phases[phase], kin = observed.phases[KINDRED[phase]];
  const writes = phase === 'implementation' || phase === 'repair';
  const runCalls = observed.runs.reduce((most, run) => Math.max(most, run.calls), 0);
  const prior = priorCalls(phase, scope, knownDefects, policy);
  // The same holds for what the phase is expected to use, as long as one of the observed instances ended without a result.
  const average = seen => Math.max(ceilDiv(seen.calls, seen.instances), seen.unfinished ? prior : 0);
  let basis, expected, source;
  if (own.instances) { basis = own.maxCalls; expected = average(own); source = 'observed'; }
  else if (kin.instances) { basis = kin.maxCalls; expected = average(kin); source = 'observed_kindred_phase'; }
  else if (writes && runCalls) { basis = runCalls; expected = Math.max(runCalls, prior); source = 'observed_run'; }
  else { basis = prior; expected = prior; source = 'prior'; }
  const maxCalls = Math.max(policy.native.phases[phase].minimumCalls, percent(Math.max(basis, prior), policy.native.margins.callsPercent, 'calls'));
  if (maxCalls > platform.maxCalls) fail('platform_maximum_exceeded', {ledger: 'account.developmentCalls', required: maxCalls, maximum: platform.maxCalls});
  // Token cap of one phase instance: every call at the observed peak (or the prior), calls beyond the
  // observed run length growing by the measured growth, each with the stated margin and never above
  // the largest single reservation the platform admits.
  let maxTokens = 0;
  const projection = (model, call) => safe(model.peak + times(model.growth, Math.max(0, call - model.callsAtPeak), 'reservation'), 'reservation');
  for (let call = 1; call <= maxCalls; call += 1) {
    const projected = Math.max(projection(reservation, call), projection(reservation.prior, call));
    maxTokens += Math.min(platform.maxReservationTokens, percent(projected, policy.native.margins.reservationPercent, 'reservation'));
  }
  return {maxCalls, maxTokens: safe(maxTokens, 'native.phases'), expectedCalls: Math.min(expected, maxCalls), source};
}

const REVIEW_LEAD = {implementation: 2, verification: 2, review: 2, 'final-review': 1, repair: 0, complete: 0};

function stageCalls(prior, assignments, observed, platform, field) {
  const expected = times(assignments, prior.callsPerAssignment, field);
  const max = times(assignments + prior.revisionAssignments, prior.callsPerAssignment + prior.retryCallsPerAssignment, field);
  const tokensPerCall = Math.min(platform.maxReservationTokens,
    Math.max(prior.tokensPerCall, percent(observed.peakCallReservedTokens, prior.marginPercent, field)));
  const expectedPerCall = observed.calls > 0 ? Math.min(tokensPerCall, ceilDiv(observed.actualTokens, observed.calls)) : Math.min(tokensPerCall, prior.expectedTokensPerCall);
  return {expected, max, tokensPerCall, maxTokens: times(max, tokensPerCall, field), expectedTokens: times(expected, expectedPerCall, field)};
}

function assemble(context, contingencyRepairs, contingencyTurnLimit) {
  const {policy, platform, observed, scope, organization, nextAction, verification, prices, reservation} = context;
  const rounds = policy.native.rounds;
  const implementing = nextAction === 'implementation' ? 1 : 0;
  const knownDefects = verification.passed ? 0 : verification.failures;
  let expectedRepairs = implementing ? rounds.expectedRepairsAfterImplementation
    : knownDefects > 0 ? Math.min(rounds.maxExpectedRepairs, ceilDiv(knownDefects, rounds.defectsPerRepairRound)) : 0;
  if (nextAction === 'repair') expectedRepairs = Math.max(1, expectedRepairs);
  const maxRepairs = expectedRepairs + contingencyRepairs;
  const maxReviews = maxRepairs + REVIEW_LEAD[nextAction];

  const estimate = Object.fromEntries(NATIVE_PHASES.map(phase => [phase, phaseEstimate(phase, {...context, knownDefects})]));
  // One cap for both review kinds: the bound holds however the host names a review instance.
  const review = estimate.review.maxCalls >= estimate.final_review.maxCalls ? estimate.review : estimate.final_review;
  const reviewCalls = review.maxCalls;
  const cap = (remaining, phase) => (remaining ? {maxCalls: phase.maxCalls, maxTokens: phase.maxTokens} : {maxCalls: 0, maxTokens: 0});
  const phases = {
    implementation: cap(implementing, estimate.implementation),
    repair: cap(maxRepairs, estimate.repair),
    review: cap(maxReviews, review),
    final_review: cap(maxReviews, review),
  };
  const nativeCalls = phases.implementation.maxCalls + times(maxRepairs, phases.repair.maxCalls, 'native.maxCalls') +
    times(maxReviews, phases.review.maxCalls, 'native.maxCalls') + phases.final_review.maxCalls;
  const nativeTokens = phases.implementation.maxTokens + times(maxRepairs, phases.repair.maxTokens, 'native.maxTokens') +
    times(maxReviews, phases.review.maxTokens, 'native.maxTokens') + phases.final_review.maxTokens;

  const expectedReviews = maxReviews ? Math.min(maxReviews + 1, expectedRepairs + (REVIEW_LEAD[nextAction] ? 1 : 0)) : 0;
  const expectedNativeCalls = implementing * estimate.implementation.expectedCalls + expectedRepairs * estimate.repair.expectedCalls +
    expectedReviews * Math.min(reviewCalls, Math.max(estimate.review.expectedCalls, estimate.final_review.expectedCalls));
  // Calls of phases that ended without a result are the short ones at the start of a conversation.
  const unfinished = NATIVE_PHASES.some(phase => observed.phases[phase].unfinished) || !NATIVE_PHASES.some(phase => observed.phases[phase].instances);
  const expectedPerCall = Math.max(observed.native.calls > 0 ? ceilDiv(observed.native.actualTokens, observed.native.calls) : 0, unfinished ? policy.native.expected.tokensPerCall : 0);
  const expectedNativeTokens = Math.min(nativeTokens, times(expectedNativeCalls, expectedPerCall, 'native.expected'));

  // Wall time: every native call plus one verification pass per resume, implementation and repair round.
  const timed = NATIVE_PHASES.reduce((sum, phase) => ({calls: sum.calls + observed.phases[phase].calls, seconds: sum.seconds + observed.phases[phase].seconds}), {calls: 0, seconds: 0});
  // Faster calls than the prior do not shorten the time either: too few runs would end the plan before its work.
  const secondsPerCall = Math.max(policy.native.run.secondsPerCall, timed.calls > 0 && timed.seconds > 0 ? ceilDiv(timed.seconds, timed.calls) : 0);
  const verificationSeconds = safe(policy.native.run.verificationBaseSeconds +
    times(times(scope.contract.scenarios, Math.max(1, scope.contract.profiles), 'scope.contract'), policy.native.run.verificationSecondsPerScenarioProfile, 'scope.contract') +
    times(scope.contract.modelScenarios, policy.native.run.verificationSecondsPerModelScenario, 'scope.contract'), 'scope.contract');
  const nativeSeconds = times(nativeCalls, secondsPerCall, 'native.seconds') + times(1 + implementing + maxRepairs, verificationSeconds, 'native.seconds');
  const timeoutSeconds = policy.native.run.timeoutSeconds;
  const maxDispatches = Math.min(policy.native.dispatches.maximum, platform.maxDispatches,
    Math.max(1, ceilDiv(nativeSeconds, timeoutSeconds)) + policy.native.dispatches.contingency);

  const completionPrior = policy.stages.completion;
  const completion = stageCalls(completionPrior, organization?.completionContracts || completionPrior.assignments, observed.completion, platform, 'stages.completion');
  const assessmentPrior = policy.stages.assessment;
  const assessment = stageCalls(assessmentPrior, assessmentPrior.assignments, observed.assessment, platform, 'stages.assessment');

  let management = null;
  if (organization) {
    const prior = policy.stages.management;
    const expectedTurns = prior.baseTurns + ceilDiv(organization.requiringManagement, prior.exceptionsPerTurn);
    const policyContingency = Math.max(prior.minimumContingencyTurns, percent(expectedTurns, prior.contingencyPercent, 'stages.management'));
    const contingencyTurns = contingencyTurnLimit === null ? policyContingency : Math.min(policyContingency, contingencyTurnLimit);
    const maxTurns = expectedTurns + contingencyTurns;
    const tokensPerTurn = Math.max(prior.tokensPerTurn, observed.management.peakMissionTokens, platform.managementMissionTokens);
    const paidTurns = ceilDiv(observed.management.calls, prior.callsPerTurn);
    const expectedPerTurn = Math.min(tokensPerTurn, paidTurns > 0 ? ceilDiv(observed.management.actualTokens, paidTurns) : prior.expectedTokensPerTurn);
    management = {
      expectedTurns, maxTurns, contingencyTurns, policyContingency, tokensPerTurn,
      maxTokens: times(maxTurns, tokensPerTurn, 'stages.management'),
      missionSlots: maxTurns + percent(maxTurns, prior.unpaidTurnSlotsPercent, 'stages.management'),
      expectedTokens: times(expectedTurns, expectedPerTurn, 'stages.management'),
    };
  }

  const stageSeconds = times(completion.max, completionPrior.secondsPerCall, 'window') + times(assessment.max, assessmentPrior.secondsPerCall, 'window') +
    (management ? times(management.maxTurns, policy.stages.management.secondsPerTurn, 'window') : 0) + policy.stages.delivery.seconds + policy.stages.release.seconds;
  const planSeconds = safe(times(maxDispatches, timeoutSeconds, 'window') + stageSeconds, 'window');
  const smartFloor = organization?.smartFloorSeconds ?? 0;
  // The plan time must fit BEFORE the point where the contracts' own estimates stop admitting a call.
  const windowSeconds = Math.max(policy.window.minimumSeconds, platform.minDurationSeconds,
    safe(smartFloor + percent(planSeconds, 100 + policy.window.contingencyPercent, 'window'), 'window'));

  const maxTokens = {native: nativeTokens, completion: completion.maxTokens, management: management?.maxTokens ?? 0, assessment: assessment.maxTokens};
  const exposure = Object.fromEntries(PRICED_ROLES.map(role => [role, prices[role] ? ceilBig(BigInt(maxTokens[role]) * prices[role].maximum, MILLION) : 0n]));
  const maxExposure = PRICED_ROLES.reduce((sum, role) => sum + exposure[role], 0n);
  // Expected cost at the model actually assigned: the measured input/output mix where the task has one,
  // otherwise the dearer of that model's two prices.
  const mixed = observed.native.inputTokens + observed.native.outputTokens;
  const expectedNative = mixed > 0
    ? ceilBig(BigInt(expectedNativeTokens) * (BigInt(observed.native.inputTokens) * prices.native.input + BigInt(observed.native.outputTokens) * prices.native.output), BigInt(mixed) * MILLION)
    : ceilBig(BigInt(expectedNativeTokens) * prices.native.ledger, MILLION);
  const expectedTokens = {native: expectedNativeTokens, completion: completion.expectedTokens, management: management?.expectedTokens ?? 0, assessment: assessment.expectedTokens};
  const expectedStages = ['completion', 'management', 'assessment'].reduce((sum, role) => sum + (prices[role] ? ceilBig(BigInt(expectedTokens[role]) * prices[role].ledger, MILLION) : 0n), 0n);
  const expectedCost = expectedNative + expectedStages < maxExposure ? expectedNative + expectedStages : maxExposure;

  return {
    implementing, knownDefects, expectedRepairs, contingencyRepairs, maxRepairs, maxReviews, estimate, phases, reservation,
    nativeCalls, nativeTokens, expectedNativeCalls, expectedTokens, secondsPerCall, maxDispatches, timeoutSeconds,
    completion, assessment, management, windowSeconds, planSeconds, smartFloor, maxTokens, maxExposure, expectedCost,
    totalTokens: safe(nativeTokens + completion.maxTokens + assessment.maxTokens + (management?.maxTokens ?? 0), 'totals.maxTokens'),
    totalCalls: safe(nativeCalls + completion.max + assessment.max + (management?.maxTurns ?? 0), 'totals.maxCalls'),
  };
}

// First platform maximum the draft would exceed, or null. Order is fixed so the result is deterministic.
// The account, project and organization requirements repeat the arithmetic the database applies when it
// derives the owner terms, so a plan that passes here is not refused there for a platform maximum.
function platformBreach(draft, context) {
  const {platform, organization, account} = context;
  const native = {calls: draft.nativeCalls, tokens: draft.nativeTokens};
  const completion = {calls: draft.completion.max, tokens: draft.completion.maxTokens};
  const assessment = {calls: draft.assessment.max, tokens: draft.assessment.maxTokens};
  if (draft.totalTokens > platform.maxCumulativeTokens) return {ledger: 'plan.maxTokens', required: draft.totalTokens, maximum: platform.maxCumulativeTokens};
  if (draft.totalCalls > platform.maxCalls) return {ledger: 'plan.maxCalls', required: draft.totalCalls, maximum: platform.maxCalls};
  // While native work remains the whole completion and assessment reserves stay free on top of it.
  const completionTokens = native.tokens > 0 ? Math.max(account.limits.completionTokens, completion.tokens) : completion.tokens;
  const completionCalls = native.calls > 0 ? Math.max(account.limits.completionCalls, completion.calls) : completion.calls;
  const assessmentTokens = native.tokens > 0 || completion.tokens > 0 ? Math.max(account.limits.assessmentTokens, assessment.tokens) : assessment.tokens;
  const developmentTokens = account.missionTokens + native.tokens + completionTokens;
  const accountTokens = Math.max(account.spentTokens + account.heldTokens + native.tokens + completionTokens + assessmentTokens,
    account.limits.developmentTokens, developmentTokens);
  if (accountTokens > platform.maxCumulativeTokens) return {ledger: 'account.cumulativeTokens', required: accountTokens, maximum: platform.maxCumulativeTokens};
  const developmentCalls = account.missionCalls + native.calls + completionCalls;
  if (developmentCalls > platform.maxCalls) return {ledger: 'account.developmentCalls', required: developmentCalls, maximum: platform.maxCalls};
  const assessmentCalls = Math.max(account.limits.assessmentCalls, assessment.calls);
  if (assessmentCalls > platform.maxCalls) return {ledger: 'account.assessmentCalls', required: assessmentCalls, maximum: platform.maxCalls};
  const projectTokens = account.projectUsedTokens + draft.totalTokens;
  if (projectTokens > platform.maxProjectTokens) return {ledger: 'project.tokenAllowance', required: projectTokens, maximum: platform.maxProjectTokens};
  if (organization) {
    const ceiling = organization.heldExposure + draft.maxExposure;
    if (ceiling > BigInt(platform.organizationCeilingCapMicrousd))
      return {ledger: 'organization.ceilingMicrousd', required: ceiling.toString(), maximum: platform.organizationCeilingCapMicrousd};
  }
  if (draft.windowSeconds > platform.maxDurationSeconds) return {ledger: 'window.seconds', required: draft.windowSeconds, maximum: platform.maxDurationSeconds};
  return null;
}

// Plain names for the statement the owner reads.
const LEDGER_NAMES = {
  'plan.maxTokens': 'the plan token total',
  'plan.maxCalls': 'the plan call total',
  'account.cumulativeTokens': 'the developer account token total',
  'account.developmentCalls': 'the developer account call total',
  'account.assessmentCalls': 'the assessment call total',
  'project.tokenAllowance': 'the project token allowance',
  'organization.ceilingMicrousd': 'the organization spending ceiling',
  'window.seconds': 'the execution window',
};

const plural = (amount, word) => amount + ' ' + word + (amount === 1 ? '' : 's');

function contingencyStatement(draft, context, clamp) {
  const {policy} = context;
  const margins = policy.native.margins;
  const sources = new Set(NATIVE_PHASES.filter(phase => draft.phases[phase].maxCalls > 0).map(phase => draft.estimate[phase].source));
  const basis = sources.size === 0 ? 'No paid native phase remains.'
    : [...sources].every(source => source === 'prior') ? 'Native call and token caps are policy priors for a task without settled history'
      : 'Native call and token caps are this task\'s observed usage, never below the policy priors,' + (sources.has('prior') ? ' which alone size a phase that was never observed,' : '');
  const parts = [
    'The maximum covers ' + plural(draft.maxRepairs, 'repair round') + ' (' + draft.expectedRepairs + ' expected from ' +
      plural(draft.knownDefects, 'known defect') + ', ' + draft.contingencyRepairs + ' contingency) and up to ' + plural(draft.maxReviews + (draft.maxReviews ? 1 : 0), 'review') + '.',
    sources.size === 0 ? basis : basis + ' plus ' + (margins.callsPercent - 100) + '% calls and ' + (margins.reservationPercent - 100) + '% reservation margin.',
  ];
  if (draft.management) parts.push('Management: up to ' + plural(draft.management.maxTurns, 'turn') + ' (' + draft.management.expectedTurns + ' expected, ' + draft.management.contingencyTurns + ' contingency).');
  parts.push('Time: up to ' + plural(draft.maxDispatches, 'run') + ' and ' + policy.window.contingencyPercent + '% time contingency.');
  if (clamp) parts.push('Contingency was reduced from the policy\'s ' + plural(clamp.policyRepairs, 'repair round') + ' and ' + plural(clamp.policyTurns, 'management turn') +
    ' to stay within the platform maximum for ' + clamp.ledgers.map(ledger => LEDGER_NAMES[ledger]).join(' and ') + '.');
  const statement = parts.join(' ');
  if (statement.length > 600) fail('statement_too_long');
  return statement;
}

/**
 * Builds the delivery-plan-v1 for the remaining work of one native development task.
 *
 * checkpoint   authenticated checkpoint record (or a clean-baseline record for a task that never ran)
 * snapshot     lifecycle snapshot: `model` of the developer approval, `deliveryContext.platform` / `.account`
 * history      settled history: {native:{...,runs:[]}, phases:[verified phase observations], management, completion, assessment}
 * scope        {allowedPaths, changedFiles, changedLines, contract:{scenarios, steps, modelScenarios, profiles, requirements}, releaseTarget?}
 * prices       per-role verified prices; copied verbatim into basis.prices
 * organization organization allocations and state, or null for a project without an organization
 * policy       parsed config/delivery-policy.json
 */
export function deliveryPlan({checkpoint, snapshot, history, scope, prices, organization, policy}) {
  assertDeliveryPolicy(policy);
  if (!isObject(checkpoint)) fail('checkpoint_invalid', {field: 'checkpoint'});
  const approvalModel = snapshot?.model;
  if (typeof approvalModel !== 'string' || !approvalModel) fail('input_invalid', {field: 'snapshot.model'});
  const sourceCommit = [checkpoint.completedCheckpointSha, checkpoint.checkpointSha].find(sha => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
  if (!sourceCommit) fail('checkpoint_invalid', {field: 'checkpointSha'});
  const platform = platformLimits(snapshot, policy);
  const observedHistory = historyOf(history);
  const context = {
    policy, platform,
    observed: observedHistory,
    scope: scopeOf(scope),
    organization: organizationOf(organization),
    account: accountOf(snapshot, observedHistory, organization),
    nextAction: nextActionOf(checkpoint),
    verification: verificationOf(checkpoint, policy),
    // Management is charged only where an organization exists; the other roles are always part of a delivery.
    prices: priceTable(prices, approvalModel, platform, PRICED_ROLES.filter(role => role !== 'management' || (organization !== undefined && organization !== null))),
  };
  context.reservation = reservationModel(context.observed, context.scope, policy);

  // Contingency is the only thing ever reduced to fit a platform maximum, and the plan says so.
  let contingencyRepairs = policy.native.rounds.contingencyRepairs, turnLimit = null, clamp = null, draft;
  for (;;) {
    draft = assemble(context, contingencyRepairs, turnLimit);
    const breach = platformBreach(draft, context);
    if (!breach) break;
    clamp = clamp ?? {policyRepairs: policy.native.rounds.contingencyRepairs, policyTurns: draft.management?.policyContingency ?? 0, ledgers: []};
    if (!clamp.ledgers.includes(breach.ledger)) clamp.ledgers.push(breach.ledger);
    if (contingencyRepairs > 0) contingencyRepairs -= 1;
    else if (draft.management && draft.management.contingencyTurns > 0) turnLimit = draft.management.contingencyTurns - 1;
    else fail('platform_maximum_exceeded', breach);
  }

  const {observed, verification} = context;
  const stages = [
    {id: 'completion', calls: {expected: draft.completion.expected, max: draft.completion.max}, tokensPerCall: draft.completion.tokensPerCall, maxTokens: draft.completion.maxTokens},
    ...(draft.management ? [{id: 'management', turns: {expected: draft.management.expectedTurns, max: draft.management.maxTurns},
      tokensPerTurn: draft.management.tokensPerTurn, maxTokens: draft.management.maxTokens, missionSlots: draft.management.missionSlots}] : []),
    {id: 'assessment', calls: {expected: draft.assessment.expected, max: draft.assessment.max}, tokensPerCall: draft.assessment.tokensPerCall,
      maxTokens: draft.assessment.maxTokens, missionSlots: policy.stages.assessment.missionSlots},
    {id: 'delivery'},
    {id: 'release', target: context.scope.releaseTarget ?? policy.stages.release.target},
  ];
  return {
    kind: DELIVERY_PLAN_KIND,
    policyDigest: deliveryPolicyDigest(policy),
    basis: {
      checkpoint: {
        runId: checkpoint.runId === undefined || checkpoint.runId === null ? '' : String(checkpoint.runId),
        sourceCommit,
        nextAction: context.nextAction,
        repairIteration: count(checkpoint.lastCompleted?.adaptiveRepair?.iteration, 'checkpoint.repairIteration'),
        verification: {passed: verification.passed, failedStages: verification.failedStages, failures: verification.failures},
      },
      change: {allowedPaths: context.scope.allowedPaths, changedFiles: context.scope.changedFiles, changedLines: context.scope.changedLines},
      observed: {
        native: {
          calls: observed.native.calls, reservedTokens: observed.native.reservedTokens, actualTokens: observed.native.actualTokens,
          peakReservedTokens: observed.native.peakReservedTokens, inputTokens: observed.native.inputTokens, outputTokens: observed.native.outputTokens,
          runs: observed.runs.length, reservation: {source: draft.reservation.source, peakTokens: draft.reservation.peak, growthPerCallTokens: draft.reservation.growth},
          secondsPerCall: draft.secondsPerCall,
          phases: Object.fromEntries(NATIVE_PHASES.map(phase => [phase, {
            instances: observed.phases[phase].instances, maxCalls: observed.phases[phase].maxCalls, source: draft.estimate[phase].source,
          }])),
        },
        management: {missions: observed.management.missions, calls: observed.management.calls, actualTokens: observed.management.actualTokens, peakMissionTokens: observed.management.peakMissionTokens},
        completion: {calls: observed.completion.calls, actualTokens: observed.completion.actualTokens, peakCallReservedTokens: observed.completion.peakCallReservedTokens},
        assessment: {calls: observed.assessment.calls, actualTokens: observed.assessment.actualTokens, peakCallReservedTokens: observed.assessment.peakCallReservedTokens},
        contract: context.scope.contract,
        ...(context.organization ? {organization: {
          exceptionsUnresolved: context.organization.unresolved, exceptionsRequiringManagement: context.organization.requiringManagement,
          completionContracts: context.organization.completionContracts, smartEstimateFloorSeconds: context.organization.smartFloorSeconds,
        }} : {}),
        knownDefects: draft.knownDefects,
        expected: {nativeCalls: draft.expectedNativeCalls, nativeTokens: draft.expectedTokens.native, completionTokens: draft.expectedTokens.completion,
          managementTokens: draft.expectedTokens.management, assessmentTokens: draft.expectedTokens.assessment},
        planSeconds: draft.planSeconds,
      },
      prices: structuredClone(prices),
    },
    native: {
      model: approvalModel,
      phases: draft.phases,
      rounds: {expectedRepairs: draft.expectedRepairs, contingencyRepairs: draft.contingencyRepairs, maxRepairs: draft.maxRepairs, maxReviews: draft.maxReviews},
      maxCalls: draft.nativeCalls,
      maxTokens: draft.nativeTokens,
      maxDispatches: draft.maxDispatches,
      run: {timeoutSeconds: draft.timeoutSeconds},
    },
    stages,
    window: {seconds: draft.windowSeconds},
    contingency: {statement: contingencyStatement(draft, context, clamp), repairs: draft.contingencyRepairs, managementTurns: draft.management?.contingencyTurns ?? 0},
    totals: {maxTokens: draft.totalTokens, maxCalls: draft.totalCalls, maxExposureMicrousd: draft.maxExposure.toString(), expectedMicrousd: draft.expectedCost.toString()},
  };
}

// ------------------------------------------------------------- validation ----

/**
 * Re-checks a plan against the arithmetic the database enforces when a plan is offered.
 * Returns a list of problems (empty when the plan is consistent). The database stays authoritative;
 * this lets the server refuse an inconsistent plan with a typed reason before offering it.
 */
export function deliveryPlanProblems(plan, {prices = null, approvalModel = null, platform = null, smartEstimateFloorSeconds = 0} = {}) {
  const problems = [];
  const check = (ok, path) => { if (!ok) problems.push(path); };
  if (!isObject(plan) || plan.kind !== DELIVERY_PLAN_KIND) return ['kind'];
  check(typeof plan.policyDigest === 'string' && /^[a-f0-9]{64}$/.test(plan.policyDigest), 'policyDigest');
  const walk = (value, path) => {
    if (typeof value === 'number') check(isInt(value), path);
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, path + '[' + index + ']'));
    else if (isObject(value)) for (const [key, item] of Object.entries(value)) walk(item, path ? path + '.' + key : key);
  };
  walk(plan, '');
  const native = plan.native, rounds = native?.rounds, phases = native?.phases;
  if (!isObject(native) || !isObject(rounds) || !isObject(phases) || !NATIVE_PHASES.every(phase => isObject(phases[phase]))) return [...problems, 'native'];
  for (const phase of NATIVE_PHASES) {
    check(isInt(phases[phase].maxCalls) && isInt(phases[phase].maxTokens) && phases[phase].maxTokens >= phases[phase].maxCalls, 'native.phases.' + phase);
    check((phases[phase].maxCalls === 0) === (phases[phase].maxTokens === 0), 'native.phases.' + phase + '.zero');
  }
  if (approvalModel !== null) check(native.model === approvalModel, 'native.model');
  check(rounds.maxRepairs === rounds.expectedRepairs + rounds.contingencyRepairs, 'native.rounds.maxRepairs');
  const total = key => phases.implementation[key] + rounds.maxRepairs * phases.repair[key] + rounds.maxReviews * phases.review[key] + phases.final_review[key];
  check(native.maxCalls === total('maxCalls'), 'native.maxCalls');
  check(native.maxTokens === total('maxTokens'), 'native.maxTokens');
  // The database refuses a plan that leaves the native run nothing at all.
  check(native.maxCalls >= 1 && native.maxTokens >= 1, 'native.empty');
  if (platform) for (const phase of NATIVE_PHASES)
    check(phases[phase].maxTokens <= phases[phase].maxCalls * platform.maxReservationTokens && phases[phase].maxCalls <= platform.maxCalls, 'native.phases.' + phase + '.platform');
  check(isInt(native.maxDispatches) && native.maxDispatches >= 1 && native.maxDispatches <= (platform?.maxDispatches ?? 50), 'native.maxDispatches');
  check(isInt(native.run?.timeoutSeconds) && native.run.timeoutSeconds >= 60, 'native.run.timeoutSeconds');
  check(isInt(plan.window?.seconds) && plan.window.seconds >= (native.run?.timeoutSeconds ?? 0) + smartEstimateFloorSeconds, 'window.seconds');
  if (platform) check(plan.window?.seconds >= platform.minDurationSeconds && plan.window?.seconds <= platform.maxDurationSeconds, 'window.seconds.platform');
  const order = ['completion', 'management', 'assessment', 'delivery', 'release'];
  const stages = Array.isArray(plan.stages) ? plan.stages : [];
  check(Array.isArray(plan.stages) && stages.every(stage => isObject(stage) && order.includes(stage.id)), 'stages');
  check(stages.map(stage => order.indexOf(stage?.id)).every((position, index, all) => index === 0 || position > all[index - 1]), 'stages.order');
  const stage = id => stages.find(item => item?.id === id) ?? null;
  const stageTokens = {native: native.maxTokens, completion: 0, management: 0, assessment: 0};
  let stageCallTotal = 0;
  for (const id of ['completion', 'assessment']) {
    const item = stage(id);
    if (!item) continue;
    check(isObject(item.calls) && isInt(item.calls.expected) && isInt(item.calls.max) && item.calls.expected <= item.calls.max, 'stages.' + id + '.calls');
    check(isInt(item.tokensPerCall) && item.maxTokens === (item.calls?.max ?? 0) * item.tokensPerCall, 'stages.' + id + '.maxTokens');
    if (platform) check(item.tokensPerCall <= platform.maxReservationTokens, 'stages.' + id + '.tokensPerCall');
    stageTokens[id] = item.maxTokens; stageCallTotal += item.calls?.max ?? 0;
  }
  const management = stage('management');
  if (management) {
    check(isObject(management.turns) && isInt(management.turns.expected) && isInt(management.turns.max) && management.turns.expected <= management.turns.max, 'stages.management.turns');
    check(isInt(management.tokensPerTurn) && management.maxTokens === (management.turns?.max ?? 0) * management.tokensPerTurn, 'stages.management.maxTokens');
    check(isInt(management.missionSlots) && management.missionSlots >= (management.turns?.max ?? 0), 'stages.management.missionSlots');
    // A turn cap below the allowance every management mission receives would not bound a turn.
    if (platform && isInt(platform.managementMissionTokens) && (management.turns?.max ?? 0) > 0)
      check(management.tokensPerTurn >= platform.managementMissionTokens, 'stages.management.tokensPerTurn');
    stageTokens.management = management.maxTokens; stageCallTotal += management.turns?.max ?? 0;
  }
  const release = stage('release');
  if (release) check(RELEASE_TARGETS.includes(release.target), 'stages.release.target');
  const totals = plan.totals;
  if (!isObject(totals)) return [...problems, 'totals'];
  check(totals.maxTokens === PRICED_ROLES.reduce((sum, role) => sum + stageTokens[role], 0), 'totals.maxTokens');
  check(totals.maxCalls === native.maxCalls + stageCallTotal, 'totals.maxCalls');
  if (platform) check(totals.maxTokens <= platform.maxCumulativeTokens && totals.maxCalls <= platform.maxCalls, 'totals.platform');
  check(isMoney(totals.maxExposureMicrousd) && isMoney(totals.expectedMicrousd) &&
    BigInt(isMoney(totals.expectedMicrousd) ? totals.expectedMicrousd : '0') <= BigInt(isMoney(totals.maxExposureMicrousd) ? totals.maxExposureMicrousd : '0'), 'totals.expectedMicrousd');
  if (prices) {
    check(canonical(plan.basis?.prices) === canonical(prices), 'basis.prices');
    const exposure = PRICED_ROLES.reduce((sum, role) => sum + ceilBig(BigInt(stageTokens[role]) *
      BigInt(isMoney(prices[role]?.maximum?.ledgerMicrousdPerMillion) ? prices[role].maximum.ledgerMicrousdPerMillion : '0'), MILLION), 0n);
    check(totals.maxExposureMicrousd === exposure.toString(), 'totals.maxExposureMicrousd');
    // Every role the plan charges needs a verified, non-zero maximum price.
    for (const role of PRICED_ROLES) if (stageTokens[role] > 0)
      check(isMoney(prices[role]?.maximum?.ledgerMicrousdPerMillion) && BigInt(prices[role].maximum.ledgerMicrousdPerMillion) > 0n, 'basis.prices.' + role);
  }
  const statement = plan.contingency?.statement;
  check(typeof statement === 'string' && statement.length > 0 && statement.length <= 600, 'contingency.statement');
  check(plan.contingency?.repairs === rounds.contingencyRepairs, 'contingency.repairs');
  check(isInt(plan.contingency?.managementTurns) && plan.contingency.managementTurns <= (management?.turns?.max ?? 0), 'contingency.managementTurns');
  check(Object.keys(plan).length === 8 && ['kind', 'policyDigest', 'basis', 'native', 'stages', 'window', 'contingency', 'totals'].every(key => key in plan), 'keys');
  check(isObject(plan.basis?.checkpoint) && typeof plan.basis.checkpoint.runId === 'string' &&
    /^[a-f0-9]{40}$/.test(plan.basis.checkpoint.sourceCommit ?? '') && NEXT_ACTIONS.includes(plan.basis.checkpoint.nextAction), 'basis.checkpoint');
  return problems;
}
