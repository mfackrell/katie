import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

// The requests of a specification mission divide a limited allowance: each stage has a share, and an earlier stage leaves
// room for the later ones. Where usage is only recorded (project_usage_metered) there is nothing to divide. The numbers
// come from PostgreSQL (specification_call_capacity); here they are fixed. No provider and no database are involved.
let answer;
const calls = [];
const {assertSpecificationStageCapacity, specificationRetryOutputLimit, specificationRoutingOutputFloor, missionOutputLimit, lifecycleContextLimit, missionInputLimit} =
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
  const revise = claim({job_key: 'revision', role: 'revise'}, {projectProfile: 'game', specificationBudget: {version: 2}});
  answer = capacity(24000, 40000);
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 12000);
  answer = capacity(17000, 40000);
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 7000);
  answer = capacity(24000, 30000);
  await assert.rejects(specificationRetryOutputLimit(revise, 10000, 12000), /Specification retry cannot fit/);
  answer = capacity(30000, 30000, {metered: true});
  assert.equal(await specificationRetryOutputLimit(revise, 10000, 12000), 12000);
});

// The text of a plan without a game repeats its final browser contract, so a plan of the size that is admitted takes more
// output than the 6,000 tokens its writer always had. The rest is an offer: it never makes a request the allowance refuses.
test('the writer of a software plan answers with up to 12,000 tokens where its allowance has them, and never with fewer than 6,000', async () => {
  for (const role of ['compose', 'revise']) for (const evidence of [{specificationBudget: {version: 1}}, {projectProfile: 'software', specificationBudget: {version: 1}}, null]) {
    const writer = claim({job_key: role === 'compose' ? 'compose' : 'revision', role}, evidence), limit = (input, desired = missionOutputLimit(writer, 'input')) => specificationRetryOutputLimit(writer, input, desired);
    // What later stages need is kept from a limited allowance: 88,000 tokens before the plan is written, 24,000 before it is revised.
    const future = role === 'compose' ? 88000 : 24000;
    assert.deepEqual([missionOutputLimit(writer, 'input'), specificationRoutingOutputFloor(writer, 'input')], [12000, 6000]);
    for (const [stage, mission, input, expected] of [[40000, future + 40000, 28000, 12000], [40000, future + 40000, 28001, 11999], [30000, future + 40000, 20000, 10000], [40000, future + 26001, 20000, 6001],
      [40000, future + 25999, 20000, 6000], [20000, future + 40000, 19000, 6000], [0, future, 1, 6000], [1000, 0, 90000, 6000]]) {
      answer = capacity(stage, mission); assert.equal(await limit(input), expected, `${role}: ${stage} of the stage, ${mission} of the mission, input ${input}`);
    }
    // Where usage is only recorded, nothing is kept for later stages, and a call still has its own bound.
    for (const [room, input, expected] of [[40000, 20000, 12000], [32000, 20000, 12000], [31999, 20000, 11999], [20000, 20000, 6000]]) {
      answer = capacity(room, room, {metered: true}); assert.equal(await limit(input), expected, `${role}: ${room} for one call, input ${input}`);
    }
    // A capacity that is not known, or not granted, changes nothing: the request asks for what it always did.
    for (const unknown of [null, undefined, capacity(40000, future + 40000, {authorized: false}), capacity(undefined, future + 40000), capacity(40000, null)]) { answer = unknown; assert.equal(await limit(10000), 6000); }
    // Less is wanted, as for the edits of a saved draft: no capacity is read.
    calls.length = 0; answer = null;
    for (const desired of [3000, 6000]) assert.equal(await limit(10000, desired), desired);
    assert.equal(calls.length, 0);
  }
  const patch = claim({role: 'compose', payload: {specificationPatchBaseHash: 'hash'}});
  assert.deepEqual([missionOutputLimit(patch, ''), specificationRoutingOutputFloor(patch, '')], [3000, 3000]);
  // The output of a game plan is what it was.
  for (const [version, tokens] of [[1, 16000], [2, 10000]]) for (const role of ['compose', 'revise']) {
    const writer = claim({role}, {projectProfile: 'game', specificationBudget: {version}});
    assert.deepEqual([missionOutputLimit(writer, ''), specificationRoutingOutputFloor(writer, '')], [tokens, tokens]);
  }
  assert.equal(missionOutputLimit(claim({role: 'review'}), 'Independent assessment:\n'), 5000);
});

// The independent review of a project's plan, milestone or finished work reads the complete plan beside the work, and the
// revision of a plan reads it beside its findings. A game always had that room.
test('the review of every phase and the revision of a plan have the larger request in every project', () => {
  const evidences = [null, {}, {projectProfile: 'software'}, {projectProfile: 'game'}, {gameContract: {rules: {}}}, {gameRules: {rules: []}}];
  const wide = project_id => {
    const found = {};
    for (const project_kind of ['research', 'specification', 'development', 'assessment', 'release', 'management', null]) for (const role of ['plan', 'work', 'compose', 'review', 'revise', 'development'])
      for (const project_evidence of evidences) {
        const limit = missionInputLimit({mission: {project_id, project_kind, project_evidence, objective: 'Build the requested application.', repository_id: null}, job: {role, payload: {}}});
        assert.ok([48000, 96000].includes(limit)); if (limit === 96000) (found[`${project_kind}:${role}`] ??= []).push(evidences.indexOf(project_evidence));
      }
    return found;
  };
  const every = evidences.map((_evidence, index) => index);
  assert.deepEqual(wide('project'), {'specification:compose': [3], 'specification:review': every, 'specification:revise': every, 'development:review': every, 'assessment:review': every});
  // A mission outside a project has only what a game or a recovered plan gives it.
  assert.deepEqual(wide(null), {'specification:compose': [3], 'specification:review': [3], 'specification:revise': [3], 'development:review': [4, 5], 'assessment:review': [4, 5]});
  const recovered = {savedSpecificationCheckpoint: {}, specificationRecovery: {}};
  for (const role of ['review', 'revise', 'compose']) for (const project_id of [null, 'project'])
    assert.equal(missionInputLimit({mission: {project_id, project_kind: 'specification', project_evidence: recovered, objective: 'Build it.'}, job: {role, payload: {}}}), role === 'compose' ? 48000 : 96000);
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
