import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryProposalFromSnapshot, deliveryScope, lifecycleProposalFromSnapshot, BENCHMARK_PROPOSAL_VALIDITY_SECONDS} from '../scripts/benchmark/lifecycle-owner-proposal.mjs';
import {deliveryOffer} from '../lib/projects/lifecycle-authorization.mjs';
import {deliveryPlanProblems} from '../scripts/benchmark/delivery-plan.mjs';
import {policy, prices} from './delivery-plan.test.mjs';

const ids = {task: '0a0a0a0a-1111-4222-8333-444444444444', project: '0b0b0b0b-5555-4666-8777-888888888888', approval: '0c0c0c0c-9999-4aaa-8bbb-cccccccccccc'};
const hash = letter => letter.repeat(64), sha = letter => letter.repeat(40);
const now = 1800000000000;

// A synthetic developer task (a small service change, not a game) blocked at review.
export function developerState() {
  const record = {
    version: 2, kind: 'native-unverified-wip', taskId: ids.task, projectId: ids.project, approvalId: ids.approval, runId: 700000000123,
    ref: 'refs/tags/katie-wip/' + ids.task + '/1-1/1', checkpointSha: sha('1'), completedCheckpointSha: sha('2'), sourceTreeSha: sha('3'),
    originalBaselineSha: sha('4'), approvedScopeHash: hash('5'), approvedScope: {hash: hash('5'), contractHash: hash('6'), allowedPaths: ['services/billing/', 'tests/billing/']},
    phase: 'review', lastCompleted: {phase: 'review', verification: {passed: false, stages: [{id: 'gate', status: 'failed', failures: [{step: 1}]}]},
      adaptiveRepair: {version: 2, iteration: 0, nextAction: 'review'}},
  };
  const call = (id, input, output) => ({id, state: 'settled', model: 'coder-1', provider_usage: {input_tokens: input, output_tokens: output}});
  const snapshot = {
    authorityKind: 'ordinary-developer', model: 'coder-1', snapshotHash: hash('7'), ownerId: '0d0d0d0d-0000-4000-8000-000000000000', accountId: 'account', approvalId: ids.approval,
    revoked: false, frozen: false,
    binding: {taskId: ids.task, projectId: ids.project, scopeHash: hash('5'), baselineSha: sha('4'), contractHash: hash('6')},
    position: {cumulativeTokens: 400000, developmentTokens: 340000, developmentCalls: 20, completionTokens: 40000, completionCalls: 4, assessmentTokens: 60000, assessmentCalls: 4,
      assessmentConsumedCalls: 0, accountEncumberedTokens: 90000, developmentEncumberedTokens: 90000, developmentConsumedCalls: 7, committedMicrousd: '300000', outstandingMicrousd: '0',
      ceilingMicrousd: '5000000', expiresAt: now - 86400000},
    scope: {specification: {requirements: ['r1', 'r2', 'r3', 'r4'], allowedPaths: ['services/billing/', 'tests/billing/']},
      completionContract: {allowedPaths: ['services/billing/', 'tests/billing/'], requirements: ['r1', 'r2', 'r3', 'r4']}},
    acceptance: {path: '/billing', scenarios: [{name: 'invoice', steps: [1, 2, 3, 4, 5]}, {name: 'refund', steps: [1, 2, 3]}]},
    snapshot: {approval: {id: ids.approval, trial_id: null}, calls: [call('op-1', 9000, 600), call('op-2', 11000, 800), call('op-3', 12000, 700), call('op-4', 14000, 900), call('op-5', 8000, 300)]},
    deliveryContext: {
      version: 'delivery-context-v1',
      platform: {maxCumulativeTokens: 2000000000, maxCalls: 10000, minDurationSeconds: 60, maxDurationSeconds: 31536000, maxReservationTokens: 120000,
        maxLedgerMicrousdPerMillion: '28000000', organizationCeilingCapMicrousd: '1000000000', proposalValiditySeconds: {min: 259200, max: 2592000}, priceFreshnessSeconds: 86400},
      account: {model: 'coder-1', limits: {}, spentTokens: 90000, heldTokens: 0, exposureMicrousd: '300000', perCallMicrousd: '1440000'},
      history: {
        native: {calls: 7, reservedTokens: 120000, actualTokens: 90000, peakReservedTokens: 21000, peakActualTokens: 15000, inputTokens: 84000, outputTokens: 6000,
          runs: [{executionEpoch: 1, calls: 7, reservedTokens: 120000, actualTokens: 90000, peakReservedTokens: 21000}]},
        management: {missions: 4, calls: 9, reservedTokens: 110000, actualTokens: 80000, peakMissionTokens: 38000, peakCallReservedTokens: 30000, lastModel: 'acme:manager-small'},
        completion: {calls: 0, reservedTokens: 0, actualTokens: 0, peakCallReservedTokens: 0},
        assessment: {calls: 0, reservedTokens: 0, actualTokens: 0, peakCallReservedTokens: 0},
      },
      prices: prices(),
      organization: {authority: {ceilingMicrousd: '100000000', perCallMicrousd: '20000000', heldExposureMicrousd: '4000000'},
        project: {tokenAllowance: 900000, usedTokens: 200000, maxMissions: 24, missions: 9, maxCycles: 4, cycles: 1},
        nodes: [], package: null, contracts: [{role: 'development', estimateSeconds: 7200}, {role: 'compose', estimateSeconds: 1800}, {role: 'review', estimateSeconds: 1800}],
        exceptions: {unresolved: 3, requiringManagement: 1}, smartEstimateFloorSeconds: 7200},
    },
  };
  const observations = [
    {stage: 'implementation', completed: true, calls: 4, inputTokens: 46000, outputTokens: 3000, seconds: 200, operationIds: ['op-1', 'op-2', 'op-3', 'op-4']},
    {stage: 'initial_review', completed: true, calls: 1, inputTokens: 8000, outputTokens: 300, seconds: 30, operationIds: ['op-5']},
    // Not settled calls of this task: ignored.
    {stage: 'repair', completed: true, calls: 9, inputTokens: 1, outputTokens: 1, seconds: 1, operationIds: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9']},
    // Usage that does not match the ledger: ignored.
    {stage: 'implementation', completed: true, calls: 1, inputTokens: 5, outputTokens: 5, seconds: 1, operationIds: ['op-5']},
  ];
  const checkpoint = {...record, scopeHash: record.approvedScopeHash, runId: String(record.runId), releaseSha: sha('9')};
  return {snapshot, record, checkpoint, observations, change: {changedFiles: 6, changedLines: 310}, policy, now};
}

test('a developer proposal is the plan plus identity and validity, and nothing the database derives', () => {
  const input = developerState();
  const before = JSON.stringify(input);
  const built = deliveryProposalFromSnapshot(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(built.state, 'awaiting_owner_approval');
  assert.deepEqual(Object.keys(built.proposal).sort(), ['binding', 'checkpointSha', 'delivery', 'expiresAt', 'kind', 'snapshotHash', 'version']);
  assert.equal(built.proposal.version, 'lifecycle-owner-proposal-v1');
  assert.equal(built.proposal.kind, 'proposal_not_authorization');
  assert.deepEqual(built.proposal.binding, input.snapshot.binding);
  assert.equal(built.proposal.snapshotHash, input.snapshot.snapshotHash);
  assert.equal(built.proposal.checkpointSha, input.checkpoint.checkpointSha);
  assert.deepEqual(built.proposal.delivery, built.plan);
  // No limit, amendment, ceiling, window or guarantee is proposed by the server.
  for (const derived of ['proposed', 'current', 'additions', 'amendments', 'guaranteedCompletion', 'window', 'organizationCeiling', 'id'])
    assert.equal(derived in built.proposal, false, derived);
  // Validity: the policy's seven days, at least 72 hours, independent of the expired execution window.
  assert.equal(built.proposal.expiresAt, now + policy.proposal.validitySeconds * 1000);
  assert.ok(built.proposal.expiresAt - now >= 72 * 3600 * 1000 && built.proposal.expiresAt - now <= 30 * 86400 * 1000);
  assert.ok(input.snapshot.position.expiresAt < now);
  assert.ok(Object.isFrozen(built.proposal) && Object.isFrozen(built.proposal.delivery.native.phases));
  // The plan is the estimator's: bound to the checkpoint, priced from the snapshot, consistent.
  const plan = built.plan;
  assert.deepEqual(deliveryPlanProblems(plan, {prices: input.snapshot.deliveryContext.prices, approvalModel: 'coder-1', platform: input.snapshot.deliveryContext.platform, smartEstimateFloorSeconds: 7200}), []);
  assert.equal(plan.basis.checkpoint.runId, '700000000123');
  assert.equal(plan.basis.checkpoint.sourceCommit, sha('2'));
  assert.deepEqual(plan.basis.prices, input.snapshot.deliveryContext.prices);
  assert.deepEqual(plan.basis.change, {allowedPaths: 2, changedFiles: 6, changedLines: 310});
  assert.deepEqual(plan.basis.observed.contract, {scenarios: 2, steps: 8, modelScenarios: 0, profiles: 1, requirements: 4});
  // Only observations whose operations are settled calls of this task with matching usage are used.
  assert.deepEqual(built.observations, {offered: 4, accepted: 2});
  assert.deepEqual(plan.basis.observed.native.phases.implementation, {instances: 1, maxCalls: 4, source: 'observed'});
  assert.equal(plan.basis.observed.native.phases.repair.source, 'observed_kindred_phase');
  // Same state, same proposal (the validity end follows the clock that is passed in, the plan does not).
  assert.deepEqual(deliveryProposalFromSnapshot(developerState()), built);
  const later = deliveryProposalFromSnapshot({...developerState(), now: now + 5000});
  assert.deepEqual(later.plan, built.plan);
  assert.equal(later.proposal.expiresAt, built.proposal.expiresAt + 5000);
});

test('a developer proposal is refused without authenticated, consistent evidence', () => {
  const build = change => { const input = developerState(); change(input); return () => deliveryProposalFromSnapshot(input); };
  assert.throws(build(i => { i.record.approvedScopeHash = hash('a'); }), /Authenticated checkpoint binding differs/);
  assert.throws(build(i => { i.record.taskId = ids.project; }), /Authenticated checkpoint binding differs/);
  assert.throws(build(i => { i.snapshot.authorityKind = undefined; }), /DELIVERY_PROPOSAL_UNAVAILABLE: authority_kind/);
  assert.throws(build(i => { delete i.snapshot.deliveryContext; }), /DELIVERY_PROPOSAL_UNAVAILABLE: delivery_context_unavailable/);
  assert.throws(build(i => { i.snapshot.deliveryContext.version = 'other'; }), /delivery_context_unavailable/);
  assert.throws(build(i => { i.change = null; }), /DELIVERY_PROPOSAL_UNAVAILABLE: change_size_unavailable/);
  assert.throws(build(i => { i.change.changedLines = -1; }), /change_size_unavailable/);
  assert.throws(build(i => { i.snapshot.revoked = true; }), /DELIVERY_OFFER_REFUSED: authority_revoked_or_frozen/);
  assert.throws(build(i => { i.snapshot.frozen = true; }), /DELIVERY_OFFER_REFUSED: authority_revoked_or_frozen/);
  assert.throws(build(i => { i.snapshot.snapshotHash = 'short'; }), /DELIVERY_OFFER_REFUSED: snapshot_binding/);
  assert.throws(build(i => { i.checkpoint.taskId = ids.project; }), /DELIVERY_OFFER_REFUSED: checkpoint_binding/);
  assert.throws(build(i => { delete i.snapshot.deliveryContext.prices.management; }), /DELIVERY_PROPOSAL_UNAVAILABLE|DELIVERY_PLAN_UNAVAILABLE: prices_unavailable/);
  assert.throws(build(i => { i.snapshot.model = 'another-model'; }), /DELIVERY_PLAN_UNAVAILABLE: prices_unavailable/);
});

test('the offer builder refuses a plan that is inconsistent or bound to another checkpoint', () => {
  const input = developerState();
  const {plan, proposal} = deliveryProposalFromSnapshot(input);
  const offer = change => { const copy = structuredClone(plan); change(copy); return () => deliveryOffer({snapshot: input.snapshot, checkpoint: input.checkpoint, plan: copy, expiresAt: proposal.expiresAt}); };
  assert.deepEqual(offer(() => {})(), proposal);
  assert.throws(offer(p => { p.totals.maxTokens += 1; }), /DELIVERY_OFFER_REFUSED: plan_inconsistent:totals\.maxTokens/);
  assert.throws(offer(p => { p.native.rounds.maxRepairs += 3; }), /plan_inconsistent:native\.rounds\.maxRepairs/);
  assert.throws(offer(p => { p.basis.prices.native.maximum.ledgerMicrousdPerMillion = '1'; }), /plan_inconsistent:basis\.prices/);
  assert.throws(offer(p => { p.native.model = 'another-model'; }), /plan_inconsistent:native\.model/);
  assert.throws(offer(p => { p.basis.checkpoint.runId = '1'; }), /DELIVERY_OFFER_REFUSED: plan_checkpoint/);
  assert.throws(offer(p => { p.basis.checkpoint.sourceCommit = sha('f'); }), /DELIVERY_OFFER_REFUSED: plan_checkpoint/);
  assert.throws(offer(p => { p.kind = 'delivery-capacity-v2'; }), /DELIVERY_OFFER_REFUSED: plan_kind/);
  assert.throws(() => deliveryOffer({snapshot: input.snapshot, checkpoint: input.checkpoint, plan, expiresAt: 1.5}), /DELIVERY_OFFER_REFUSED: validity/);
});

test('scope counts come from the authenticated record and the contract in the snapshot', () => {
  const {snapshot, record} = developerState();
  assert.deepEqual(deliveryScope({snapshot, record, change: {changedFiles: 0, changedLines: 0}}),
    {allowedPaths: 2, changedFiles: 0, changedLines: 0, contract: {scenarios: 2, steps: 8, modelScenarios: 0, profiles: 1, requirements: 4}});
  // A project with a registered model and declared profiles is counted the same way.
  const other = structuredClone(snapshot);
  other.scope.specification.game = {acceptance: {scenarios: [1, 2, 3, 4, 5, 6, 7]}};
  other.acceptance.profiles = ['a', 'b', 'c'];
  assert.deepEqual(deliveryScope({snapshot: other, record, change: {changedFiles: 1, changedLines: 2}, releaseTarget: 'preview'}).contract,
    {scenarios: 2, steps: 8, modelScenarios: 7, profiles: 3, requirements: 4});
  assert.equal(deliveryScope({snapshot: other, record, change: {changedFiles: 1, changedLines: 2}, releaseTarget: 'preview'}).releaseTarget, 'preview');
});

test('the forecast-based path of the benchmark arm keeps its own bounded validity', () => {
  assert.equal(BENCHMARK_PROPOSAL_VALIDITY_SECONDS, 3600);
  const {snapshot, record} = developerState();
  assert.throws(() => lifecycleProposalFromSnapshot({snapshot, record, now, validitySeconds: 0}), /Proposal validity invalid/);
  assert.throws(() => lifecycleProposalFromSnapshot({snapshot, record: {...record, projectId: 'other'}, now}), /Authenticated checkpoint binding differs/);
});

test('a task that never ran is planned from the commit its first run starts from, from implementation to production', () => {
  const input = developerState(), start = sha('8');
  // What authenticatedLifecycleCheckpoint returns for a task the database attests never ran (developer_first_run_baseline).
  input.record = {taskId: ids.task, projectId: ids.project, originalBaselineSha: sha('4'), baseSha: start, approvedScopeHash: hash('5'),
    approvedScope: {contractHash: hash('6'), allowedPaths: ['services/billing/', 'tests/billing/']}, checkpointSha: start, runId: ''};
  input.checkpoint = {kind: 'first-run-baseline', version: 1, taskId: ids.task, projectId: ids.project, scopeHash: hash('5'), checkpointSha: start, runId: ''};
  input.observations = []; input.change = {changedFiles: 0, changedLines: 0}; input.snapshot.snapshot.calls = [];
  const {plan, proposal} = deliveryProposalFromSnapshot(input);
  assert.deepEqual({runId: plan.basis.checkpoint.runId, sourceCommit: plan.basis.checkpoint.sourceCommit, nextAction: plan.basis.checkpoint.nextAction},
    {runId: '', sourceCommit: start, nextAction: 'implementation'});
  assert.equal(plan.stages.find(stage => stage.id === 'release').target, 'production', 'the release phase can deliver it');
  assert.equal(proposal.checkpointSha, start);
  assert.equal(deliveryOffer({snapshot: input.snapshot, checkpoint: input.checkpoint, plan, expiresAt: proposal.expiresAt}).checkpointSha, start);
  assert.throws(() => deliveryOffer({snapshot: input.snapshot, checkpoint: {...input.checkpoint, checkpointSha: sha('7')}, plan, expiresAt: proposal.expiresAt}),
    /DELIVERY_OFFER_REFUSED: plan_checkpoint/);
  assert.throws(() => deliveryOffer({snapshot: input.snapshot, checkpoint: {...input.checkpoint, runId: '7'}, plan, expiresAt: proposal.expiresAt}),
    /DELIVERY_OFFER_REFUSED: plan_checkpoint/);
  // A record bound to another approved baseline is never planned.
  assert.throws(() => deliveryProposalFromSnapshot({...input, record: {...input.record, originalBaselineSha: sha('3')}}));
});
