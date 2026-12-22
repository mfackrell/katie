import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

// The requests of a specification mission divide a limited allowance: each stage has a share, and an earlier stage leaves
// room for the later ones. Where usage is only recorded (project_usage_metered) there is nothing to divide. The numbers
// come from PostgreSQL (specification_call_capacity); here they are fixed. No provider and no database are involved.
let answer;
const calls = [];
const {assertSpecificationStageCapacity, specificationRetryOutputLimit, lifecycleContextLimit, missionInputLimit} =
  modules({'@/lib/missions/store': {rpc: async (name, args) => { calls.push({name, args}); return answer; }}})('@/lib/missions/request-budget');
const claim = (job, evidence = {specificationBudget: {version: 1}}) => ({job: {id: 'job', lease: 'lease', ...job}, mission: {project_kind: 'specification', project_evidence: evidence}});
const capacity = (stage, mission, over = {}) => ({authorized: true, remainingTokens: mission, callsRemaining: 5, routingCallsRemaining: 5, stageRemainingTokens: stage, ...over});

test('a stage above its share is refused only where the allowance is limited', async () => {
  const compose = claim({job_key: 'compose', role: 'compose'});
  answer = capacity(30000, 118000);
  await assertSpecificationStageCapacity(compose, 30000);
  await assert.rejects(assertSpecificationStageCapacity(compose, 30001), error => error.name === 'MissionAdmissionError' && error.requestedTokens === 30001 + 88000);
  // A share that is used up, and an allowance that leaves nothing for the later stages.
  for (const [stage, mission] of [[1000, 118000], [30000, 90000]]) {
    answer = capacity(stage, mission); await assert.rejects(assertSpecificationStageCapacity(compose, 20000), /protected future stages 88000/);
  }
  answer = capacity(200000, 200000, {metered: true});
  await assertSpecificationStageCapacity(compose, 150000);
  await assertSpecificationStageCapacity(compose, 150000, 50000);
  await assertSpecificationStageCapacity(claim({job_key: 'review_again', role: 'review'}), 60000);
  // What one call can hold still bounds it, and so does an assignment that may not run.
  await assert.rejects(assertSpecificationStageCapacity(compose, 150000, 50001), /protected future stages 0/);
  answer = capacity(200000, 200000, {metered: true, authorized: false});
  await assert.rejects(assertSpecificationStageCapacity(compose, 1), error => error.name === 'MissionAdmissionError');
  answer = null;
  await assert.rejects(assertSpecificationStageCapacity(compose, 1), error => error.name === 'MissionAdmissionError');
  assert.ok(calls.every(call => call.name === 'specification_call_capacity' && call.args.p_id === 'job' && call.args.p_lease === 'lease'));
});

test('a repeated draft keeps its room to answer where usage is only recorded', async () => {
  const revise = claim({job_key: 'revision', role: 'revise'}, {specificationBudget: {version: 2}});
  answer = capacity(24000, 40000);
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 12000);
  answer = capacity(17000, 40000);
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 7000);
  answer = capacity(24000, 30000);
  await assert.rejects(specificationRetryOutputLimit(revise, 10000, 12000), /Specification retry cannot fit/);
  answer = capacity(30000, 30000, {metered: true});
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 12000);
});

test('the size a lead may declare for a saved assignment never exceeds the request it runs in', () => {
  const kinds = ['research', 'specification', 'development', 'assessment', 'release', 'management', null], roles = ['plan', 'work', 'compose', 'review', 'revise', 'other', undefined];
  const evidences = [null, {}, {projectProfile: 'game'}, {projectProfile: 'software'}, {gameContract: {path: '/x'}}, {gameRules: {rules: []}}, {gameContract: []}, {projectProfile: 'game', gameContract: {path: '/x'}}];
  const wide = [];
  for (const project_kind of kinds) for (const role of roles) for (const project_evidence of evidences) {
    const mission = {project_id: 'project', project_kind, project_evidence, objective: 'Build the requested game.', repository_id: null};
    const limit = lifecycleContextLimit(role, mission);
    assert.ok([48000, 96000].includes(limit) && limit <= missionInputLimit({mission, job: {role, payload: {}}}), JSON.stringify({project_kind, role, project_evidence}));
    if (limit === 96000) wide.push(project_kind + ':' + role);
  }
  assert.deepEqual([...new Set(wide)].sort(), ['assessment:review', 'specification:compose', 'specification:review', 'specification:revise']);
  assert.equal(lifecycleContextLimit('review', null), 48000);
});
