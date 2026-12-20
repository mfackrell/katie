import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

// One pass of the mission worker claims up to three assignments and then runs them. A claim that failed used to
// end the pass before anything ran, so an assignment claimed a moment earlier lost its lease, and an attempt,
// without having executed. Synthetic missions and assignments only.
const claimOf = n => ({
  mission: {id: 'mission-' + n, project_kind: 'organization_work', objective: 'Summarise the saved findings', project_evidence: {}, team: []},
  job: {id: 'assignment-' + n, lease: 'lease-' + n, role: 'work', attempts: 1, instruction: 'Summarise the saved findings', payload: {capability: 'analysis'}},
});
function worker(script) {
  const calls = [], executed = [];
  let step = 0;
  const load = modules({
    '@/lib/missions/store': {rpc: async (name, args) => {
      calls.push(name);
      if (name === 'claim_mission_work') {
        const next = script[step++];
        if (next instanceof Error) throw next;
        return next === 'claim' ? claimOf(step) : null;
      }
      if (name === 'project_org_finish_work') executed.push(args.p_job);
      return null;
    }},
  });
  const {runMissionBatch} = load('@/lib/missions/worker');
  return {run: () => runMissionBatch(async () => ({text: 'Summary of the saved findings.'})), calls, executed};
}

test('a claim that fails after work was claimed in the same pass does not strand that work', async t => {
  const original = process.env.VERCEL_ENV;
  delete process.env.VERCEL_ENV;
  const errors = [], consoleError = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { if (original === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = original; console.error = consoleError; });

  const mixed = worker(['claim', Error('Mission state operation failed: SMART authority changed or expired'), 'claim']);
  const result = await mixed.run();
  assert.deepEqual(mixed.executed, ['assignment-1'], 'the assignment claimed before the failure still runs');
  assert.equal(result.claimed, 1);
  assert.equal(mixed.calls.filter(name => name === 'claim_mission_work').length, 2, 'claiming ends for this pass at the failure');
  const logged = errors.find(entry => String(entry[0]).includes('Claim failed'));
  assert.ok(logged, 'the failure is reported');
  assert.deepEqual(logged[1], {claimed: 1, detail: 'Mission state operation failed: SMART authority changed or expired'});

  const first = worker([Error('database unavailable'), 'claim']);
  await assert.rejects(first.run, /database unavailable/, 'a pass that claimed nothing still fails as before');
  assert.deepEqual(first.executed, []);

  const ordinary = worker(['claim', 'claim', 'claim', 'claim']);
  assert.equal((await ordinary.run()).claimed, 3, 'an ordinary pass is unchanged: at most three assignments');
  assert.deepEqual(ordinary.executed.sort(), ['assignment-1', 'assignment-2', 'assignment-3']);
});
