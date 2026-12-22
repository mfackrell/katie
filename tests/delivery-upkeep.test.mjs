import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const {deliveryUpkeepAction, firstRunCandidate, awaitsDispatchClaim, dispatchClaimedAt, claimedDispatchApproval} = modules()('@/lib/projects/delivery-upkeep');
const bound = 'a'.repeat(40), newer = 'b'.repeat(40);
const live = (continuation, over = {}) => ({state: 'none', stale: false, capacity: null, continuation, ...over});
const stalled = {eligible: false, reason: 'no_progress_on_release', ownerDecisionRequired: true, previousReleaseSha: bound};

test('a stop without progress continues under the same owner decision only when this server runs another release', () => {
  assert.equal(deliveryUpkeepAction(live(stalled), newer), 'continue');
  // The release that produced the stop, or an unknown one, leaves the decision with the owner.
  assert.equal(deliveryUpkeepAction(live(stalled), bound), 'propose');
  assert.equal(deliveryUpkeepAction(live(stalled), null), 'propose');
  assert.equal(deliveryUpkeepAction(live(stalled)), 'propose');
  assert.equal(deliveryUpkeepAction(live(stalled), 'not-a-commit'), 'propose');
  assert.equal(deliveryUpkeepAction(live({...stalled, previousReleaseSha: null}), newer), 'propose');
  // A proposal that already awaits the owner does not hold back the plan's next run after a new release.
  assert.equal(deliveryUpkeepAction(live(stalled, {state: 'pending'}), newer), 'continue');
  assert.equal(deliveryUpkeepAction(live(stalled, {state: 'pending'}), bound), 'wait');
});

test('every other state keeps its action whatever release the server runs', () => {
  for (const release of [null, bound, newer]) {
    assert.equal(deliveryUpkeepAction(live({eligible: true, reason: 'run_time_exhausted'}), release), 'continue');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'stop_reason_terminal', ownerDecisionRequired: true, previousReleaseSha: bound}), release), 'propose');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'max_dispatches_reached', ownerDecisionRequired: true, previousReleaseSha: bound}), release), 'propose');
    assert.equal(deliveryUpkeepAction(live(null), release), 'propose');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'stop_reason_terminal', ownerDecisionRequired: true}, {state: 'pending'}), release), 'wait');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'stop_reason_terminal', ownerDecisionRequired: true}, {state: 'pending', stale: true}), release), 'propose');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'authority_current'}, {state: 'authorized', capacity: {consumed: false}}), release), 'wait');
    assert.deepEqual(deliveryUpkeepAction(live({eligible: false, reason: 'calls_unsettled'}), release), {impediment: 'calls_unsettled'});
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'authority_current'}, {capacity: {guaranteed: true}}), release), 'wait');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'authority_current'}, {capacity: {guaranteed: false, retryable: false}}), release), 'propose');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'run_in_flight'}), release), 'wait');
  }
});

test('a task is a first-run candidate only while its saved state shows no run', () => {
  assert.equal(firstRunCandidate({projectId: 'p'}), true);
  assert.equal(firstRunCandidate({attempted: false, developerApprovalId: 'plan', lifecycleProposalId: 'proposal'}), true, 'a decided first plan is still a first run');
  for (const marker of ['receipt', 'runId', 'runUrl', 'issueNumber', 'issueUrl', 'prNumber', 'prUrl', 'dispatchStartedAt', 'developerDispatchSince',
    'developerReleaseSha', 'developerDispatchRunPending', 'ungrantedStop', 'dispatchFailure'])
    assert.equal(firstRunCandidate({[marker]: null}), false, marker);
  for (const attempted of [true, null, 'false', 0]) assert.equal(firstRunCandidate({attempted}), false, String(attempted));
  for (const external of [null, undefined, [], 'x', 7]) assert.equal(firstRunCandidate(external), false, String(external));
});

test('a task awaits a dispatch claim while its saved state names an approval and no claim', () => {
  assert.equal(awaitsDispatchClaim({developerApprovalId: 'plan'}), true);
  assert.equal(awaitsDispatchClaim({developerApprovalId: 'plan', attempted: true, issueNumber: 7, receipt: {outcome: 'BLOCKED'}, dispatchStartedAt: '2026-11-01T12:00:00Z'}), true,
    'whatever earlier runs left behind');
  assert.equal(awaitsDispatchClaim({developerApprovalId: 'plan', developerDispatchSince: '2026-11-01T12:00:00Z'}), false, 'the claim was made');
  for (const claim of [null, undefined, '', false]) assert.equal(awaitsDispatchClaim({developerApprovalId: 'plan', developerDispatchSince: claim}), true, String(claim));
  for (const approval of [undefined, null, '', 7, {}]) assert.equal(awaitsDispatchClaim({developerApprovalId: approval}), false, String(approval));
  for (const external of [null, undefined, [], 'x', 7]) assert.equal(awaitsDispatchClaim(external), false, String(external));
});

test('the time of a dispatch claim is read only from a saved approval and a saved claim', () => {
  assert.equal(dispatchClaimedAt({developerApprovalId: 'plan', developerDispatchSince: '2026-11-01T12:00:00.000Z'}), Date.parse('2026-11-01T12:00:00.000Z'));
  assert.equal(dispatchClaimedAt({developerApprovalId: 'plan'}), null, 'no claim');
  assert.equal(dispatchClaimedAt({developerDispatchSince: '2026-11-01T12:00:00.000Z'}), null, 'no approval');
  for (const claim of ['not a time', '', null, 1793534400000, {}]) assert.equal(dispatchClaimedAt({developerApprovalId: 'plan', developerDispatchSince: claim}), null, String(claim));
  for (const external of [null, undefined, [], 'x', 7]) assert.equal(dispatchClaimedAt(external), null, String(external));
  // The two never hold together: a task either awaits its claim or has one.
  for (const external of [{developerApprovalId: 'plan'}, {developerApprovalId: 'plan', developerDispatchSince: '2026-11-01T12:00:00.000Z'}])
    assert.notEqual(awaitsDispatchClaim(external), dispatchClaimedAt(external) !== null);
});

test('the approval whose dispatch was claimed is read only from a saved approval and a saved claim', () => {
  assert.equal(claimedDispatchApproval({developerApprovalId: 'plan', developerDispatchSince: '2026-11-01T12:00:00.000Z'}), 'plan');
  assert.equal(claimedDispatchApproval({developerApprovalId: 'plan'}), null, 'no claim');
  assert.equal(claimedDispatchApproval({developerDispatchSince: '2026-11-01T12:00:00.000Z'}), null, 'no approval');
  for (const claim of [null, undefined, false, 1793534400000, {}]) assert.equal(claimedDispatchApproval({developerApprovalId: 'plan', developerDispatchSince: claim}), null, String(claim));
  for (const approval of [undefined, null, '', 7, {}]) assert.equal(claimedDispatchApproval({developerApprovalId: approval, developerDispatchSince: '2026-11-01T12:00:00.000Z'}), null, String(approval));
  for (const external of [null, undefined, [], 'x', 7]) assert.equal(claimedDispatchApproval(external), null, String(external));
});

test('an approval whose one dispatch was claimed is not held for the dispatcher once the database asks for a decision', () => {
  const authorized = {state: 'authorized', capacity: {approvalId: 'plan', consumed: false, guaranteed: true}};
  for (const release of [null, bound, newer]) {
    for (const reason of ['max_dispatches_reached', 'stop_reason_terminal', 'stop_reason_unknown']) {
      const asks = live({eligible: false, reason, ownerDecisionRequired: true, previousReleaseSha: bound}, authorized);
      // Nothing can be sent for a claimed approval again: the decision is proposed now, not when its window ends.
      assert.equal(deliveryUpkeepAction(asks, release, 'plan'), 'propose', reason);
      // Without a claim of exactly this approval the dispatcher still owns it.
      assert.equal(deliveryUpkeepAction(asks, release), 'wait', reason);
      assert.equal(deliveryUpkeepAction(asks, release, null), 'wait', reason);
      assert.equal(deliveryUpkeepAction(asks, release, 'earlier-plan'), 'wait', reason);
    }
    // Only a decision the database asks for: a dispatch that may still run, and a state that needs none, wait.
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'run_in_flight', ownerDecisionRequired: false}, authorized), release, 'plan'), 'wait');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'authority_current'}, authorized), release, 'plan'), 'wait');
    assert.equal(deliveryUpkeepAction(live(null, authorized), release, 'plan'), 'wait');
    // What the database allows by itself is done as before, and one live proposal stays one.
    assert.equal(deliveryUpkeepAction(live({eligible: true, reason: 'lost_dispatch'}, authorized), release, 'plan'), 'continue');
    assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'max_dispatches_reached', ownerDecisionRequired: true}, {...authorized, state: 'pending'}), release, 'plan'), 'wait');
    // A granted approval was never the dispatcher's to hold; its rule is unchanged with or without the claim.
    const granted = {state: 'authorized', capacity: {approvalId: 'plan', consumed: true, guaranteed: true}};
    for (const claim of [null, 'plan'])
      assert.equal(deliveryUpkeepAction(live({eligible: false, reason: 'stop_reason_terminal', ownerDecisionRequired: true}, granted), release, claim), 'propose');
  }
});
