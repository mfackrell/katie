import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {NATIVE_WORKER} from '../scripts/benchmark/shared-native-policy.mjs';
import {
  deliveryPlan, deliveryPlanProblems, deliveryPolicyDigest, assertDeliveryPolicy, proposalValidUntil,
  DeliveryPlanError, DELIVERY_POLICY_KEYS, NATIVE_PHASES,
} from '../scripts/benchmark/delivery-plan.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
export const policy = JSON.parse(read('../config/delivery-policy.json'));
const clone = value => structuredClone(value);
const amend = (value, change) => { const copy = clone(value); change(copy); return copy; };

const price = (provider, model, input, output, maximum = null) => ({
  expected: {provider, model, inputMicrousdPerMillion: String(input), outputMicrousdPerMillion: String(output), ledgerMicrousdPerMillion: String(Math.max(input, output))},
  maximum: maximum ?? {provider, model, ledgerMicrousdPerMillion: String(Math.max(input, output))},
});
export const prices = (model = 'coder-1') => ({
  native: price('acme', model, 2000000, 12000000),
  completion: price('acme', model, 2000000, 12000000),
  management: price('acme', 'manager-small', 3000000, 15000000, {provider: 'other', model: 'manager-large', ledgerMicrousdPerMillion: '60000000'}),
  assessment: price('acme', model, 2000000, 12000000),
});

// A task that already ran: resumed at review with a failed, structured verification result.
export const resumed = () => ({
  checkpoint: {
    runId: '900000000001', taskId: '11111111-2222-4333-8444-555555555555', projectId: '66666666-7777-4888-8999-aaaaaaaaaaaa',
    checkpointSha: 'c'.repeat(40), completedCheckpointSha: 'd'.repeat(40), phase: 'review',
    lastCompleted: {
      phase: 'review',
      verification: {version: 1, kind: 'project-verification', passed: false, stages: [
        {id: 'typecheck', status: 'passed', failures: []},
        {id: 'gate', status: 'failed', failures: [{scenario: 'a'}, {scenario: 'b'}, {scenario: 'c'}]},
        {id: 'visual', status: 'failed', failures: [{issue: 'x'}, {issue: 'y'}]},
        {id: 'browser', status: 'skipped', failures: []},
      ]},
      adaptiveRepair: {version: 2, iteration: 1, nextAction: 'review'},
    },
  },
  snapshot: {model: 'coder-1', deliveryContext: {account: {spentTokens: 240000, heldTokens: 0}}},
  history: {
    native: {calls: 20, reservedTokens: 360000, actualTokens: 240000, peakReservedTokens: 26000, inputTokens: 220000, outputTokens: 20000,
      runs: [{executionEpoch: 1, calls: 8, reservedTokens: 120000, actualTokens: 80000, peakReservedTokens: 19000},
        {executionEpoch: 2, calls: 12, reservedTokens: 240000, actualTokens: 160000, peakReservedTokens: 26000}]},
    phases: [
      {stage: 'implementation', calls: 8, inputTokens: 70000, outputTokens: 10000, seconds: 400, completed: true},
      {stage: 'implementation', calls: 10, inputTokens: 130000, outputTokens: 8000, seconds: 520, completed: true},
      {stage: 'initial_review', calls: 2, inputTokens: 20000, outputTokens: 2000, seconds: 80, completed: true},
    ],
    management: {missions: 12, calls: 24, reservedTokens: 320000, actualTokens: 200000, peakMissionTokens: 41000},
    completion: {calls: 0, reservedTokens: 0, actualTokens: 0, peakCallReservedTokens: 0},
    assessment: {calls: 0, reservedTokens: 0, actualTokens: 0, peakCallReservedTokens: 0},
  },
  scope: {allowedPaths: ['a/', 'b/', 'c/'], changedFiles: 7, changedLines: 420, contract: {scenarios: 4, steps: 60, modelScenarios: 4, profiles: 3, requirements: 9}},
  prices: prices(),
  organization: {
    authority: {ceilingMicrousd: '200000000', perCallMicrousd: '40000000', heldExposureMicrousd: '15000000'},
    project: {tokenAllowance: 1500000, usedTokens: 600000, maxMissions: 40, missions: 30, maxCycles: 4, cycles: 1},
    nodes: [], package: null,
    contracts: [{role: 'development', estimateSeconds: 14400}, {role: 'compose', estimateSeconds: 1800}, {role: 'review', estimateSeconds: 3600}],
    exceptions: {unresolved: 31, requiringManagement: 14},
    smartEstimateFloorSeconds: 14400,
  },
  policy,
});

// A different kind of project that never ran: a larger non-game service change with no history at all.
export const fresh = (size = 1) => ({
  checkpoint: {kind: 'clean-baseline', checkpointSha: 'e'.repeat(40)},
  snapshot: {model: 'coder-2'},
  history: {},
  scope: {allowedPaths: 6 * size, changedFiles: 0, changedLines: 0, contract: {scenarios: 5 * size, steps: 40 * size, modelScenarios: 0, profiles: 1, requirements: 12 * size}, releaseTarget: 'preview'},
  prices: {...prices('coder-2'), native: price('acme', 'coder-2', 500000, 4000000), completion: price('acme', 'coder-2', 500000, 4000000), assessment: price('acme', 'coder-2', 500000, 4000000)},
  organization: null,
  policy,
});

const validation = input => ({prices: input.prices, approvalModel: input.snapshot.model, smartEstimateFloorSeconds: input.organization?.smartEstimateFloorSeconds ?? 0,
  platform: {...policy.platform, ...(input.snapshot.deliveryContext?.platform ?? {})}});
const stage = (plan, id) => plan.stages.find(item => item.id === id);

test('the policy is strict, fully documented and bound by its digest', () => {
  assert.equal(assertDeliveryPolicy(policy), policy);
  assert.deepEqual(Object.keys(policy.documentation).sort(), [...DELIVERY_POLICY_KEYS].sort());
  assert.match(deliveryPolicyDigest(policy), /^[a-f0-9]{64}$/);
  assert.equal(deliveryPolicyDigest(policy), deliveryPolicyDigest(JSON.parse(JSON.stringify(policy))));
  const changed = amend(policy, p => { p.native.rounds.contingencyRepairs += 1; });
  assert.notEqual(deliveryPolicyDigest(changed), deliveryPolicyDigest(policy));
  assert.equal(deliveryPlan({...resumed(), policy: changed}).policyDigest, deliveryPolicyDigest(changed));
  assert.equal(deliveryPlan(resumed()).policyDigest, deliveryPolicyDigest(policy));
  for (const broken of [
    amend(policy, p => { delete p.native.margins.callsPercent; }),
    amend(policy, p => { p.native.margins.callsPercent = 99; }),
    amend(policy, p => { p.native.surprise = 1; }),
    amend(policy, p => { delete p.documentation['window.minimumSeconds']; }),
    amend(policy, p => { p.documentation.unknown = 'An entry that documents no key at all.'; }),
    amend(policy, p => { p.stages.release.target = 'staging'; }),
    amend(policy, p => { p.proposal.validitySeconds = 3600; }),
    amend(policy, p => { p.native.rounds.contingencyRepairs = 1.5; }),
    amend(policy, p => { delete p.upkeep; }),
    amend(policy, p => { p.upkeep.maxActionsPerPass = 0; }),
    // A dispatch is lost only after its signed handoff can no longer start a run.
    amend(policy, p => { p.upkeep.lostDispatchSeconds = p.upkeep.handoffValiditySeconds; }),
    amend(policy, p => { p.upkeep.proposalRetryMaxSeconds = p.upkeep.proposalRetrySeconds - 1; }),
  ]) assert.throws(() => deliveryPlan({...resumed(), policy: broken}), error => error instanceof DeliveryPlanError && error.reason === 'policy_invalid');
  // The policy must describe the executor: the director disposes of exceptions in pages of this size.
  const page = /const page=pending\?\[\]:open\.slice\(0,(\d+)\);/.exec(read('../lib/projects/organization.ts'));
  assert.ok(page, 'director resolution page size not found');
  assert.equal(policy.stages.management.exceptionsPerTurn, Number(page[1]));
});

test('same inputs give a byte-identical plan and the estimator reads no clock or environment', () => {
  const first = JSON.stringify(deliveryPlan(resumed()));
  assert.equal(JSON.stringify(deliveryPlan(resumed())), first);
  // Key order and observation order of the inputs do not matter.
  const reorder = value => Array.isArray(value) ? value.map(reorder)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reorder(value[key])])) : value;
  const shuffled = reorder(resumed());
  shuffled.history.phases.reverse(); shuffled.history.native.runs.reverse();
  const again = deliveryPlan({...shuffled, policy});
  assert.deepEqual(again, JSON.parse(first));
  const source = read('../scripts/benchmark/delivery-plan.mjs');
  for (const forbidden of ['Date.', 'new Date', 'Math.random', 'process.', 'performance.', 'readFile', 'fetch('])
    assert.equal(source.includes(forbidden), false, forbidden + ' must not appear in the pure estimator');
  const frozen = resumed();
  const before = JSON.stringify(frozen);
  deliveryPlan(frozen);
  assert.equal(JSON.stringify(frozen), before, 'inputs are not modified');
});

test('a resumed task is sized from its own history, defects and organization', () => {
  const input = resumed();
  const plan = deliveryPlan(input);
  assert.deepEqual(deliveryPlanProblems(plan, validation(input)), []);
  assert.equal(plan.kind, 'delivery-plan-v1');
  assert.deepEqual(plan.basis.checkpoint, {runId: '900000000001', sourceCommit: 'd'.repeat(40), nextAction: 'review', repairIteration: 1,
    verification: {passed: false, failedStages: ['gate', 'visual'], failures: 5}});
  assert.deepEqual(plan.basis.change, {allowedPaths: 3, changedFiles: 7, changedLines: 420});
  assert.deepEqual(plan.basis.prices, input.prices);
  assert.equal(plan.native.model, 'coder-1');
  // Implementation is finished: nothing is budgeted for it.
  assert.deepEqual(plan.native.phases.implementation, {maxCalls: 0, maxTokens: 0});
  // 5 known defects at 4 per round = 2 expected rounds, plus the policy's contingency.
  assert.deepEqual(plan.native.rounds, {expectedRepairs: 2, contingencyRepairs: policy.native.rounds.contingencyRepairs,
    maxRepairs: 2 + policy.native.rounds.contingencyRepairs, maxReviews: 4 + policy.native.rounds.contingencyRepairs});
  // Repair was never observed: it takes the observed implementation maximum (10 calls), but never less than the prior of
  // its scope (4 defects a round, 7 changed files), plus the stated margin.
  const rule = policy.native.phases;
  assert.equal(plan.basis.observed.native.phases.repair.source, 'observed_kindred_phase');
  const repairPrior = rule.repair.baseCalls + 4 * rule.repair.perKnownDefectCalls + 7 * rule.repair.perChangedFileCalls;
  assert.ok(repairPrior > 10);
  assert.equal(plan.native.phases.repair.maxCalls, Math.ceil(repairPrior * policy.native.margins.callsPercent / 100));
  const busier = deliveryPlan(amend(input, i => { i.history.phases[1].calls = 90; }));
  assert.equal(busier.native.phases.repair.maxCalls, Math.ceil(90 * policy.native.margins.callsPercent / 100), 'what was needed before raises the cap');
  // Review was observed with 2 calls: the prior of 7 changed files holds, and both review kinds share one cap.
  assert.equal(plan.native.phases.review.maxCalls, Math.ceil((rule.review.baseCalls + Math.ceil(7 / rule.review.changedFilesPerCall)) * policy.native.margins.callsPercent / 100));
  assert.deepEqual(plan.native.phases.final_review, plan.native.phases.review);
  // Reservation: observed peak, measured growth, stated margin, never above the platform per-call maximum.
  assert.equal(plan.basis.observed.native.reservation.source, 'observed');
  assert.equal(plan.basis.observed.native.reservation.peakTokens, 26000);
  for (const phase of ['repair', 'review']) {
    const perCall = plan.native.phases[phase].maxTokens / plan.native.phases[phase].maxCalls;
    assert.ok(perCall >= Math.ceil(26000 * policy.native.margins.reservationPercent / 100) && perCall <= policy.platform.maxReservationTokens, phase);
  }
  // Management: 14 exceptions still need a decision = 2 pages on top of the base turns; raw count (31) is not used.
  const management = stage(plan, 'management');
  const expectedTurns = policy.stages.management.baseTurns + 2;
  assert.equal(management.turns.expected, expectedTurns);
  assert.equal(management.turns.max, expectedTurns + plan.contingency.managementTurns);
  // Policy decision: management contingency is half of the expected turns (5 expected turns -> 3 extra, 8 at most).
  assert.equal(policy.stages.management.contingencyPercent, 50);
  assert.equal(plan.contingency.managementTurns, 3);
  assert.equal(management.turns.max, 8);
  assert.equal(plan.contingency.managementTurns, Math.max(policy.stages.management.minimumContingencyTurns, Math.ceil(expectedTurns * policy.stages.management.contingencyPercent / 100)));
  assert.ok(management.missionSlots >= management.turns.max);
  assert.equal(management.tokensPerTurn, policy.stages.management.tokensPerTurn);
  assert.equal(stage(plan, 'completion').calls.expected, 2 * policy.stages.completion.callsPerAssignment);
  assert.deepEqual(plan.stages.map(item => item.id), ['completion', 'management', 'assessment', 'delivery', 'release']);
  assert.equal(stage(plan, 'release').target, 'production');
  // Window: the bounded plan time with contingency must end before the contracts' own estimates stop admitting calls.
  assert.ok(plan.window.seconds >= policy.window.minimumSeconds);
  assert.ok(plan.window.seconds >= 14400 + plan.native.maxDispatches * plan.native.run.timeoutSeconds);
  assert.equal(plan.window.seconds, Math.max(policy.window.minimumSeconds, 14400 + Math.ceil(plan.basis.observed.planSeconds * (100 + policy.window.contingencyPercent) / 100)));
  assert.equal(plan.native.run.timeoutSeconds, policy.native.run.timeoutSeconds);
  assert.ok(plan.native.maxDispatches >= 1 + policy.native.dispatches.contingency);
});

test('contingency is explicit and stated in plain language', () => {
  const plan = deliveryPlan(resumed());
  assert.equal(plan.contingency.repairs, plan.native.rounds.contingencyRepairs);
  assert.ok(plan.contingency.statement.length > 0 && plan.contingency.statement.length <= 600);
  const allowance = policy.native.rounds.contingencyRepairs;
  assert.ok(plan.contingency.statement.includes(`${2 + allowance} repair rounds (2 expected from 5 known defects, ${allowance} contingency)`), plan.contingency.statement);
  assert.match(plan.contingency.statement, /plus 50% calls and 25% reservation margin/);
  assert.match(plan.contingency.statement, new RegExp('up to ' + stage(plan, 'management').turns.max + ' turns'));
  assert.match(plan.contingency.statement, new RegExp('up to ' + plan.native.maxDispatches + ' runs and 100% time contingency'));
  assert.doesNotMatch(plan.contingency.statement, /reduced/);
  const priors = deliveryPlan(fresh());
  assert.match(priors.contingency.statement, /policy priors for a task without settled history/);
});

test('a run that stopped early never makes the next plan smaller', () => {
  const first = deliveryPlan(fresh());
  // Two runs that ended after a few calls without completing a phase: no phase observation exists, only their calls.
  const stopped = calls => amend(fresh(), i => {
    i.history = {native: {calls: 2 * calls, reservedTokens: 2 * calls * 18000, actualTokens: 2 * calls * 13000, peakReservedTokens: 23803, inputTokens: 2 * calls * 12500, outputTokens: 2 * calls * 500,
      runs: [{calls, reservedTokens: calls * 18000, actualTokens: calls * 13000, peakReservedTokens: 18000}, {calls, reservedTokens: calls * 18000, actualTokens: calls * 13000, peakReservedTokens: 23803}]}, phases: []};
  });
  for (const calls of [1, 3, 6]) {
    const input = stopped(calls), next = deliveryPlan(input);
    assert.deepEqual(deliveryPlanProblems(next, validation(input)), []);
    assert.equal(next.basis.observed.native.phases.implementation.source, 'observed_run');
    for (const phase of NATIVE_PHASES) {
      assert.equal(next.native.phases[phase].maxCalls, first.native.phases[phase].maxCalls, calls + ' calls, ' + phase);
      assert.ok(next.native.phases[phase].maxTokens >= first.native.phases[phase].maxTokens, calls + ' calls, ' + phase);
    }
    assert.equal(next.basis.observed.expected.nativeCalls, first.basis.observed.expected.nativeCalls);
  }
  // The host records a phase that committed nothing with its few calls. They raise nothing and make the rest no cheaper:
  // what people are told to expect stays what it was before the first run.
  const recorded = completed => amend(stopped(4), i => { i.history.phases = [4, 4].map(calls => ({stage: 'implementation', completed, calls, inputTokens: calls * 12500, outputTokens: calls * 500, seconds: calls * 10})); });
  const told = deliveryPlan(recorded(false)), expected = plan => plan.basis.observed.expected;
  assert.equal(told.basis.observed.native.phases.implementation.source, 'observed');
  assert.deepEqual([expected(told).nativeCalls, expected(told).nativeTokens], [expected(first).nativeCalls, expected(first).nativeTokens]);
  for (const phase of NATIVE_PHASES) assert.equal(told.native.phases[phase].maxCalls, first.native.phases[phase].maxCalls, phase);
  assert.match(told.contingency.statement, /this task's observed usage, never below the policy priors, which alone size a phase that was never observed, plus/);
  // A phase that ended with a result shows what the work costs.
  assert.ok(expected(deliveryPlan(recorded(true))).nativeCalls < expected(first).nativeCalls);
  // A run that needed more than the prior still raises it, for its calls and for the size of one call.
  const more = first.native.phases.implementation.maxCalls + 10, long = deliveryPlan(stopped(more));
  assert.equal(long.native.phases.implementation.maxCalls, Math.ceil(more * policy.native.margins.callsPercent / 100));
  const heavy = deliveryPlan(amend(stopped(3), i => { i.history.native.peakReservedTokens = 90000; i.history.native.runs[1].peakReservedTokens = 90000; }));
  assert.equal(heavy.native.phases.implementation.maxCalls, first.native.phases.implementation.maxCalls);
  assert.ok(heavy.native.phases.implementation.maxTokens > first.native.phases.implementation.maxTokens);
  // Quick calls do not shorten the time of the runs, slow ones extend it.
  const paced = seconds => deliveryPlan(amend(resumed(), i => { for (const phase of i.history.phases) phase.seconds = seconds * phase.calls; }));
  const runSeconds = policy.native.run.secondsPerCall;
  assert.deepEqual([1, runSeconds, 4 * runSeconds].map(seconds => paced(seconds).basis.observed.native.secondsPerCall), [runSeconds, runSeconds, 4 * runSeconds]);
  assert.ok(paced(4 * runSeconds).native.maxDispatches > paced(1).native.maxDispatches);
});

test('the prior of one call holds the longest reply of the worker beside its instructions', () => {
  assert.ok(policy.native.reservation.baseTokens >= NATIVE_WORKER.replyTokens + 12500 + 1024, 'about 12,500 tokens hold the instructions and the request');
  assert.ok(policy.native.reservation.baseTokens + policy.native.reservation.growthPerCallTokens < policy.platform.maxReservationTokens);
});

test('every role is priced at its assigned model for the expected cost and at the routing maximum for the limit', () => {
  const input = resumed();
  const plan = deliveryPlan(input);
  const tokens = {native: plan.native.maxTokens, completion: stage(plan, 'completion').maxTokens, management: stage(plan, 'management').maxTokens, assessment: stage(plan, 'assessment').maxTokens};
  const exposure = Object.entries(tokens).reduce((sum, [role, amount]) => sum + (BigInt(amount) * BigInt(input.prices[role].maximum.ledgerMicrousdPerMillion) + 999999n) / 1000000n, 0n);
  assert.equal(plan.totals.maxExposureMicrousd, exposure.toString());
  assert.equal(plan.totals.maxTokens, Object.values(tokens).reduce((a, b) => a + b, 0));
  assert.ok(BigInt(plan.totals.expectedMicrousd) > 0n && BigInt(plan.totals.expectedMicrousd) < exposure);
  // Expected native cost uses the measured input/output mix at the assigned model's real prices.
  const expected = plan.basis.observed.expected;
  const nativeCost = (BigInt(expected.nativeTokens) * (220000n * 2000000n + 20000n * 12000000n) + 240000n * 1000000n - 1n) / (240000n * 1000000n);
  const stagesCost = [['completionTokens', 'completion'], ['managementTokens', 'management'], ['assessmentTokens', 'assessment']]
    .reduce((sum, [key, role]) => sum + (BigInt(expected[key]) * BigInt(input.prices[role].expected.ledgerMicrousdPerMillion) + 999999n) / 1000000n, 0n);
  assert.equal(plan.totals.expectedMicrousd, (nativeCost + stagesCost).toString());
  // A dearer routing maximum for management raises only the limit; a dearer assigned model raises only the expectation.
  const dearerMaximum = deliveryPlan(amend(input, i => { i.prices.management.maximum.ledgerMicrousdPerMillion = '120000000'; }));
  assert.ok(BigInt(dearerMaximum.totals.maxExposureMicrousd) > BigInt(plan.totals.maxExposureMicrousd));
  assert.equal(dearerMaximum.totals.expectedMicrousd, plan.totals.expectedMicrousd);
  assert.equal(dearerMaximum.totals.maxTokens, plan.totals.maxTokens);
  const dearerAssigned = deliveryPlan(amend(input, i => { Object.assign(i.prices.management.expected, {inputMicrousdPerMillion: '6000000', outputMicrousdPerMillion: '30000000', ledgerMicrousdPerMillion: '30000000'}); }));
  assert.ok(BigInt(dearerAssigned.totals.expectedMicrousd) > BigInt(plan.totals.expectedMicrousd));
  assert.equal(dearerAssigned.totals.maxExposureMicrousd, plan.totals.maxExposureMicrousd);
  // Unknown, unverifiable or foreign prices are refused.
  for (const broken of [
    amend(input, i => { delete i.prices.assessment; }),
    amend(input, i => { i.prices.native.expected.outputMicrousdPerMillion = '12.5'; }),
    amend(input, i => { i.prices.native.expected.model = 'another-model'; }),
    amend(input, i => { i.prices.management.maximum.ledgerMicrousdPerMillion = '0'; }),
  ]) assert.throws(() => deliveryPlan(broken), error => error instanceof DeliveryPlanError && error.reason === 'prices_unavailable');
  assert.throws(() => deliveryPlan(amend(input, i => { Object.assign(i.prices.native.expected, {outputMicrousdPerMillion: '90000000', ledgerMicrousdPerMillion: '90000000'}); i.prices.native.maximum.ledgerMicrousdPerMillion = '90000000'; })),
    error => error.reason === 'price_above_platform_maximum');
});

test('a fresh task of another kind and size is planned from documented priors and scales with its scope', () => {
  const small = deliveryPlan(fresh(1)), large = deliveryPlan(fresh(2));
  for (const [plan, input] of [[small, fresh(1)], [large, fresh(2)]]) {
    assert.deepEqual(deliveryPlanProblems(plan, validation(input)), []);
    assert.equal(plan.basis.checkpoint.nextAction, 'implementation');
    assert.equal(plan.basis.checkpoint.runId, '');
    assert.equal(plan.basis.checkpoint.sourceCommit, 'e'.repeat(40));
    assert.deepEqual(plan.basis.checkpoint.verification, {passed: false, failedStages: [], failures: 0});
    assert.equal(plan.native.model, 'coder-2');
    assert.ok(NATIVE_PHASES.every(phase => plan.basis.observed.native.phases[phase].source === 'prior'));
    assert.equal(plan.basis.observed.native.reservation.source, 'prior');
    assert.ok(plan.native.phases.implementation.maxCalls > 0);
    assert.equal(plan.native.rounds.expectedRepairs, policy.native.rounds.expectedRepairsAfterImplementation);
    // No organization: no management stage; the caller's release target is carried.
    assert.deepEqual(plan.stages.map(item => item.id), ['completion', 'assessment', 'delivery', 'release']);
    assert.equal(stage(plan, 'release').target, 'preview');
    assert.equal(plan.contingency.managementTurns, 0);
  }
  const prior = policy.native.phases.implementation;
  assert.equal(small.native.phases.implementation.maxCalls, Math.ceil((prior.baseCalls + prior.perAllowedPathCalls * 6 + prior.perScenarioCalls * 5) * policy.native.margins.callsPercent / 100));
  assert.ok(large.native.phases.implementation.maxCalls > small.native.phases.implementation.maxCalls);
  assert.ok(large.native.maxTokens > small.native.maxTokens);
  assert.ok(BigInt(large.totals.maxExposureMicrousd) > BigInt(small.totals.maxExposureMicrousd));
  assert.ok(large.native.maxDispatches >= small.native.maxDispatches);
  // Different project, different model and price: nothing of the resumed task leaks in.
  assert.notDeepEqual(small.native.phases, deliveryPlan(resumed()).native.phases);
  // A scope no plan can cover inside the platform maxima is refused with a typed reason, never truncated silently.
  const bounded = size => amend(fresh(size), i => { i.snapshot = {...i.snapshot, deliveryContext: {...(i.snapshot.deliveryContext ?? {}), platform: {maxCumulativeTokens: 10000000}}}; });
  assert.throws(() => deliveryPlan(bounded(40)), error => error instanceof DeliveryPlanError && error.reason === 'platform_maximum_exceeded');
  // The maxima themselves are far above ordinary use: the same scope is planned, not refused.
  assert.ok(deliveryPlan(fresh(40)).totals.maxTokens > 10000000);
});

// Measured in the first real round that wrote code: 43 requests to read what its files depend on, ten more for three of its nine files.
test('a round has the requests to read what its files depend on and to write all of them', () => {
  const reading = 43, perFile = 10 / 3;
  const planned = paths => deliveryPlan(amend(fresh(), i => { i.scope.allowedPaths = paths; })).native.phases;
  for (const paths of [1, 4, 9, 12]) {
    const {implementation, repair} = planned(paths);
    assert.ok(implementation.maxCalls >= reading + perFile * paths, paths + ' files: ' + implementation.maxCalls + ' requests');
    // A repair is a new session: it reads again, however little it changes.
    assert.ok(repair.maxCalls >= reading, paths + ' files: ' + repair.maxCalls + ' requests of a repair');
  }
  const one = planned(1), many = planned(31);
  assert.ok(many.implementation.maxCalls - one.implementation.maxCalls >= perFile * 30, 'every further file has its own requests');
  // Before the first run nothing is changed yet: what the task may change sizes its later repairs and reviews.
  assert.ok(many.repair.maxCalls > one.repair.maxCalls);
  assert.ok(many.review.maxCalls > one.review.maxCalls);
});

test('remaining phases follow the next action of the checkpoint', () => {
  const at = (nextAction, verification) => deliveryPlan(amend(resumed(), i => {
    i.checkpoint.lastCompleted.adaptiveRepair.nextAction = nextAction;
    if (verification !== undefined) i.checkpoint.lastCompleted.verification = verification;
  }));
  const contingency = policy.native.rounds.contingencyRepairs;
  // A pending repair is at least one expected round and needs no review before it.
  const repair = at('repair', {passed: true});
  assert.deepEqual(repair.native.rounds, {expectedRepairs: 1, contingencyRepairs: contingency, maxRepairs: 1 + contingency, maxReviews: 1 + contingency});
  // A passed verification leaves only contingency rounds.
  const finalReview = at('final-review', {passed: true});
  assert.deepEqual(finalReview.native.rounds, {expectedRepairs: 0, contingencyRepairs: contingency, maxRepairs: contingency, maxReviews: contingency + 1});
  assert.ok(BigInt(finalReview.totals.maxExposureMicrousd) < BigInt(deliveryPlan(resumed()).totals.maxExposureMicrousd));
  // An older result that does not list its failures counts as the policy's number of known defects.
  const legacy = at('review', {head: 'f'.repeat(40), detail: 'first failure only', passed: false, detailDigest: 'a'.repeat(64)});
  assert.deepEqual(legacy.basis.checkpoint.verification, {passed: false, failedStages: ['unstructured'], failures: policy.native.rounds.unstructuredFailureDefects});
  // Records without an explicit next action follow the lifecycle's own derivation.
  const implicit = deliveryPlan(amend(resumed(), i => { delete i.checkpoint.lastCompleted.adaptiveRepair; i.checkpoint.phase = 'repair'; }));
  assert.equal(implicit.basis.checkpoint.nextAction, 'repair');
  assert.equal(implicit.basis.checkpoint.repairIteration, 0);
  // Work that only awaits its closing verification still carries the contingency rounds, so a late failure is covered.
  const closing = at('complete', {passed: true});
  assert.deepEqual(closing.native.rounds, {expectedRepairs: 0, contingencyRepairs: contingency, maxRepairs: contingency, maxReviews: contingency});
  assert.deepEqual(closing.native.phases.implementation, {maxCalls: 0, maxTokens: 0});
  assert.ok(closing.native.maxCalls > 0);
  assert.deepEqual(deliveryPlanProblems(closing, {approvalModel: 'coder-1'}), []);
  // With no contingency at all nothing is left for the native run; the validator reports what the database refuses.
  const complete = deliveryPlan(amend(resumed(), i => { i.checkpoint.lastCompleted.adaptiveRepair.nextAction = 'complete'; i.checkpoint.lastCompleted.verification = {passed: true}; i.policy = amend(policy, p => { p.native.rounds.contingencyRepairs = 0; }); }));
  assert.equal(complete.native.maxCalls, 0);
  assert.equal(complete.native.maxTokens, 0);
  assert.deepEqual(deliveryPlanProblems(complete, {approvalModel: 'coder-1'}), ['native.empty']);
  assert.throws(() => at('surprise'), error => error.reason === 'checkpoint_invalid');
  assert.throws(() => deliveryPlan(amend(resumed(), i => { i.checkpoint.checkpointSha = 'short'; delete i.checkpoint.completedCheckpointSha; })), error => error.reason === 'checkpoint_invalid');
});

test('caps respect the platform maxima; contingency is clamped visibly and never silently', () => {
  const input = resumed();
  const full = deliveryPlan(input), roomy = 100 * full.totals.maxTokens;
  // A per-call maximum below the projected reservation caps every phase's per-call share.
  const tight = deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {maxReservationTokens: 20000}; }));
  for (const phase of ['repair', 'review', 'final_review']) assert.equal(tight.native.phases[phase].maxTokens, tight.native.phases[phase].maxCalls * 20000);
  assert.ok(stage(tight, 'completion').tokensPerCall <= 20000);
  // A token maximum that the full plan exceeds removes contingency rounds, and the plan says so in plain words.
  const noContingency = deliveryPlan({...input, policy: amend(policy, p => { p.native.rounds.contingencyRepairs = 0; })});
  const limited = amend(input, i => { i.snapshot.deliveryContext.platform = {maxCumulativeTokens: full.totals.maxTokens - 1, maxProjectTokens: roomy}; });
  const clamped = deliveryPlan(limited);
  assert.ok(clamped.native.rounds.contingencyRepairs < full.native.rounds.contingencyRepairs);
  assert.equal(clamped.contingency.repairs, clamped.native.rounds.contingencyRepairs);
  assert.match(clamped.contingency.statement, new RegExp(`Contingency was reduced from the policy's ${policy.native.rounds.contingencyRepairs} repair rounds and \\d+ management turns to stay within the platform maximum for the plan token total\\.`));
  assert.ok(clamped.totals.maxTokens <= full.totals.maxTokens - 1);
  assert.deepEqual(deliveryPlanProblems(clamped, validation(limited)), []);
  // The developer account is charged with what it already spent and holds plus the native, completion and
  // assessment maxima; an account that already consumed a lot reaches its own maximum first.
  const spent = 3000000;
  const accountTokens = plan => spent + plan.native.maxTokens + stage(plan, 'completion').maxTokens + stage(plan, 'assessment').maxTokens;
  const busy = amend(input, i => { i.snapshot.deliveryContext.account = {spentTokens: spent, heldTokens: 0};
    i.snapshot.deliveryContext.platform = {maxCumulativeTokens: accountTokens(full) - 1, maxProjectTokens: roomy}; });
  const account = deliveryPlan(busy);
  assert.ok(account.native.rounds.contingencyRepairs < full.native.rounds.contingencyRepairs);
  assert.match(account.contingency.statement, /platform maximum for the developer account token total\./);
  assert.ok(accountTokens(account) <= accountTokens(full) - 1);
  // Reserves the account already holds for completion and assessment stay free on top of the native work.
  const reserved = amend(busy, i => { i.snapshot.deliveryContext.account.limits = {completionTokens: stage(full, 'completion').maxTokens + 700000, assessmentTokens: 1, completionCalls: 1, assessmentCalls: 1, developmentTokens: 1};
    i.snapshot.deliveryContext.platform.maxCumulativeTokens = accountTokens(full) + 100000; });
  assert.match(deliveryPlan(reserved).contingency.statement, /the developer account token total/);
  assert.doesNotMatch(deliveryPlan(amend(reserved, i => { delete i.snapshot.deliveryContext.account.limits; })).contingency.statement, /reduced/);
  // The project allowance counts every stage, with or without an organization.
  const project = amend(input, i => { i.snapshot.deliveryContext.project = {usedTokens: policy.platform.maxCumulativeTokens - full.totals.maxTokens + 1}; });
  assert.match(deliveryPlan(project).contingency.statement, /platform maximum for the project token allowance\./);
  const alone = amend(fresh(1), i => { i.snapshot.deliveryContext = {project: {usedTokens: policy.platform.maxCumulativeTokens - deliveryPlan(fresh(1)).totals.maxTokens + 1}}; });
  assert.match(deliveryPlan(alone).contingency.statement, /platform maximum for the project token allowance\./);
  assert.ok(deliveryPlan(alone).native.rounds.contingencyRepairs < deliveryPlan(fresh(1)).native.rounds.contingencyRepairs);
  // The organization money cap clamps too (repairs first, then management turns).
  const capped = amend(input, i => { i.snapshot.deliveryContext.platform = {organizationCeilingCapMicrousd: (15000000n + BigInt(noContingency.totals.maxExposureMicrousd) - 1n).toString()}; });
  const money = deliveryPlan(capped);
  assert.equal(money.native.rounds.contingencyRepairs, 0);
  assert.ok(money.contingency.managementTurns < full.contingency.managementTurns);
  assert.match(money.contingency.statement, /platform maximum for the organization spending ceiling/);
  assert.ok(15000000n + BigInt(money.totals.maxExposureMicrousd) <= BigInt(capped.snapshot.deliveryContext.platform.organizationCeilingCapMicrousd));
  // A lower dispatch bound stated by the database wins over the policy.
  assert.equal(deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {maxDispatches: 2}; })).native.maxDispatches, 2);
  assert.ok(full.native.maxDispatches > 2);
  // When even the plan without any contingency does not fit, no plan is produced.
  assert.throws(() => deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {maxCumulativeTokens: 300000, maxProjectTokens: 20000000}; })),
    error => error instanceof DeliveryPlanError && error.reason === 'platform_maximum_exceeded' && error.detail.ledger === 'plan.maxTokens');
  assert.throws(() => deliveryPlan(amend(busy, i => { i.snapshot.deliveryContext.platform.maxCumulativeTokens = noContingency.totals.maxTokens + 1; i.snapshot.deliveryContext.account.spentTokens = noContingency.totals.maxTokens; })),
    error => error instanceof DeliveryPlanError && error.reason === 'platform_maximum_exceeded' && error.detail.ledger === 'account.cumulativeTokens');
  assert.throws(() => deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {maxDurationSeconds: 3600}; })), error => error.reason === 'platform_maximum_exceeded' && error.detail.ledger === 'window.seconds');
  assert.throws(() => deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {maxCalls: 0}; })), error => error.reason === 'input_invalid');
});

test('a management turn is never capped below the allowance every management mission receives', () => {
  const input = resumed();
  const prior = policy.stages.management.tokensPerTurn;
  assert.equal(stage(deliveryPlan(input), 'management').tokensPerTurn, prior);
  // The database states the allowance the scheduler really gives: the cap follows it upwards.
  const raised = amend(input, i => { i.snapshot.deliveryContext.platform = {managementMissionTokens: prior + 5000}; });
  const plan = deliveryPlan(raised);
  assert.equal(stage(plan, 'management').tokensPerTurn, prior + 5000);
  assert.equal(stage(plan, 'management').maxTokens, stage(plan, 'management').turns.max * (prior + 5000));
  assert.deepEqual(deliveryPlanProblems(plan, validation(raised)), []);
  // A smaller stated allowance never lowers the policy's own cap.
  assert.equal(stage(deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {managementMissionTokens: 1000}; })), 'management').tokensPerTurn, prior);
  // The validator refuses a plan whose turn cap is below the allowance.
  assert.deepEqual(deliveryPlanProblems(deliveryPlan(input), {...validation(input), platform: {...validation(input).platform, managementMissionTokens: prior + 1}}),
    ['stages.management.tokensPerTurn']);
  assert.throws(() => deliveryPlan(amend(input, i => { i.snapshot.deliveryContext.platform = {managementMissionTokens: -1}; })), error => error.reason === 'input_invalid');
});

test('a role the plan does not charge needs no price; a role it charges must have one', () => {
  // No organization: no management turn is planned, so a missing management price does not block the plan.
  const input = amend(fresh(1), i => { i.prices.management = null; });
  const plan = deliveryPlan(input);
  assert.equal(plan.basis.prices.management, null);
  assert.deepEqual(plan.stages.map(item => item.id), ['completion', 'assessment', 'delivery', 'release']);
  assert.deepEqual(deliveryPlanProblems(plan, validation(input)), []);
  // With an organization the management turns are charged: no verified price, no plan.
  assert.throws(() => deliveryPlan(amend(resumed(), i => { i.prices.management = null; })),
    error => error instanceof DeliveryPlanError && error.reason === 'prices_unavailable' && error.detail.role === 'management');
  // A plan that charges a role without a price is reported by the validator.
  const charged = deliveryPlan(resumed());
  assert.deepEqual(deliveryPlanProblems(charged, {...validation(resumed()), prices: {...resumed().prices, management: null}}), ['basis.prices', 'totals.maxExposureMicrousd', 'basis.prices.management']);
});

test('plans hold integers and micro-USD strings only and carry identifiers only in basis.checkpoint', () => {
  for (const input of [resumed(), fresh(2)]) {
    const plan = deliveryPlan(input);
    const walk = (value, path) => {
      if (typeof value === 'number') assert.ok(Number.isSafeInteger(value) && value >= 0, path);
      else if (Array.isArray(value)) value.forEach((item, index) => walk(item, path + '[' + index + ']'));
      else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => walk(item, path + '.' + key));
      else assert.ok(typeof value === 'string' || typeof value === 'boolean', path + ' has type ' + typeof value);
    };
    walk(plan, 'plan');
    assert.match(plan.totals.maxExposureMicrousd, /^[0-9]{1,15}$/);
    assert.match(plan.totals.expectedMicrousd, /^[0-9]{1,15}$/);
    const {checkpoint, ...basis} = plan.basis;
    const outside = JSON.stringify({...plan, basis});
    for (const identifier of [input.checkpoint.runId, input.checkpoint.taskId, input.checkpoint.projectId, input.checkpoint.checkpointSha, input.checkpoint.completedCheckpointSha].filter(Boolean))
      assert.equal(outside.includes(String(identifier)), false, 'identifier outside basis.checkpoint');
    assert.doesNotMatch(outside, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  }
});

test('the plan validator reports tampered arithmetic', () => {
  const input = resumed();
  const plan = deliveryPlan(input);
  const tampered = change => deliveryPlanProblems(amend(plan, change), validation(input));
  assert.deepEqual(tampered(p => { p.totals.maxTokens -= 1; }), ['totals.maxTokens']);
  assert.deepEqual(tampered(p => { p.native.maxCalls += 1; }), ['native.maxCalls', 'totals.maxCalls']);
  assert.deepEqual(tampered(p => { p.native.rounds.maxRepairs += 1; }), ['native.rounds.maxRepairs', 'native.maxCalls', 'native.maxTokens']);
  assert.deepEqual(tampered(p => { p.totals.maxExposureMicrousd = '1'; }), ['totals.expectedMicrousd', 'totals.maxExposureMicrousd']);
  assert.deepEqual(tampered(p => { p.basis.prices.native.maximum.ledgerMicrousdPerMillion = '1'; }), ['basis.prices']);
  assert.deepEqual(tampered(p => { p.window.seconds = 100; }), ['window.seconds']);
  assert.deepEqual(tampered(p => { p.stages.reverse(); }), ['stages.order']);
  assert.deepEqual(tampered(p => { p.contingency.repairs += 1; }), ['contingency.repairs']);
  assert.deepEqual(tampered(p => { p.native.model = 'other'; }), ['native.model']);
  assert.deepEqual(tampered(p => { p.native.maxDispatches = 51; }), ['native.maxDispatches']);
  assert.deepEqual(tampered(p => { p.extra = 1; }), ['extra', 'keys'].slice(1));
  assert.deepEqual(tampered(p => { p.contingency.managementTurns = 99; }), ['contingency.managementTurns']);
  assert.deepEqual(tampered(p => { p.stages[1].missionSlots = 0; }), ['stages.management.missionSlots']);
  assert.deepEqual(tampered(p => { p.stages[0].tokensPerCall = 1.5; }), ['stages[0].tokensPerCall', 'stages.completion.maxTokens']);
  assert.deepEqual(deliveryPlanProblems({kind: 'something-else'}), ['kind']);
});

test('proposal validity comes from the policy and stays inside the range the database accepts', () => {
  const now = 1800000000000;
  assert.equal(proposalValidUntil({now, policy}), now + policy.proposal.validitySeconds * 1000);
  assert.ok(policy.proposal.validitySeconds >= 72 * 3600 && policy.proposal.validitySeconds <= 30 * 86400);
  // A stricter database range wins over the policy default.
  assert.equal(proposalValidUntil({now, policy, platform: {proposalValiditySeconds: {min: 864000, max: 2592000}}}), now + (864000 + 3600) * 1000);
  assert.equal(proposalValidUntil({now, policy, platform: {proposalValiditySeconds: {min: 259200, max: 432000}}}), now + (432000 - 3600) * 1000);
  assert.throws(() => proposalValidUntil({now, policy, platform: {proposalValiditySeconds: {min: 10, max: 5}}}), error => error.reason === 'input_invalid');
  assert.throws(() => proposalValidUntil({now: -1, policy}), error => error.reason === 'input_invalid');
});
