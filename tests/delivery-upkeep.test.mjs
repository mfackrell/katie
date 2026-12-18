import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const {deliveryUpkeepAction} = modules()('@/lib/projects/delivery-upkeep');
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
