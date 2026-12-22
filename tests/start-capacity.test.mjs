import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {measuring, measuredStart, jsonbText, packageContract, startGoal, developmentInput} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import * as frozen from './fixtures/start-composition-frozen.mjs';
import {projectMarkerBytes} from '../scripts/project-context.mjs';

// The size of a phase start is measured where the start is composed. One module composes the starts, so that what is
// measured before a plan is approved, before a package is commissioned and before a stop is lifted is what starts.
const NAMES = ['development.objective', 'development.evidence', 'development.input', 'development.marker', 'assessment.objective', 'assessment.evidence'];
const HASH = 'b'.repeat(64), BASE = 'a'.repeat(40), HEAD = 'c'.repeat(40);
const organization = {strategy: {purpose: 'Deliver “the game”', direction: 'One pilot', outcomes: ['Playable'], milestones: [], organizations: []}, acceptedComponents: [{id: 'c1', area: 'rules'}]};
const strategyEvidence = async (_id, proposed) => proposed ? {...organization, strategy: proposed} : organization;
const load = (db, evidence = strategyEvidence) => modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => db},
  '@/lib/projects/organization': {organizationProjectEvidence: evidence}})('@/lib/projects/start-capacity');
const capacity = load({});
const browser = name => ({path: '/pilot', scenarios: [{name, steps: [{action: 'click', selector: '#move'}, {action: 'expectText', selector: '#state', value: 'Moved'}]}]});
const softwarePlan = () => ({name: 'Board', summary: 'A usable board', requirements: ['Move the token.', 'Keep the state.'], allowedPaths: ['app/pilot/', 'lib/pilot/'],
  milestones: [{title: 'Board', instruction: 'Build the board', contract: browser('Move')}, {title: 'State', instruction: 'Keep “the state”', contract: browser('Reload')}], finalContract: browser('Reload')});
const gamePlan = () => { const g = gameFixture(); return {...softwarePlan(), allowedPaths: g.allowedPaths, finalContract: g.contract, game: g.game,
  milestones: [{title: 'Rules', instruction: 'Build the rules', contract: browser('Move')}, {title: 'Final', instruction: 'Finish the game', contract: g.contract}]}; };
const project = (over = {}) => ({id: randomUUID(), profile: 'software', objective: 'Build a board – with every rule.', clarifications: 'Keep it small.', organization_version: 0, status: 'running',
  phase: 'development', milestone_index: 0, spec: softwarePlan(), approval_hash: HASH, approved_hash: HASH, baseline_sha: BASE, verified_sha: null, preview: null, detail: null,
  completion_contract: {version: 1, ownerAgentId: randomUUID(), stoppingCondition: 'The complete outcome is verified.'}, ...over});
const every = function* () {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) for (const milestone_index of [0, 1]) for (const verified_sha of [null, HEAD])
    yield project({profile, organization_version, milestone_index, verified_sha, spec: profile === 'game' ? gamePlan() : softwarePlan()});
};
const same = (actual, expected, what) => { assert.equal(JSON.stringify(actual), JSON.stringify(expected), what); assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), JSON.parse(JSON.stringify(expected ?? null)), what); };

test('the shared builders compose every start exactly as it was composed before', async () => {
  for (const p of every()) {
    const label = `${p.profile} ${p.organization_version} ${p.milestone_index} ${p.verified_sha}`;
    for (const trial of [false, true]) assert.equal(await capacity.projectSource(p, trial), frozen.frozenSource(p, organization, trial), label);
    const source = frozen.frozenSource(p, organization, false);
    for (const prior of [null, {id: 'predecessor'}]) {
      assert.equal(capacity.researchObjective(p, source, Boolean(prior)), frozen.frozenResearch(p, source, prior), label);
      assert.equal(capacity.specificationObjective(p, source, Boolean(prior)), frozen.frozenSpecification(p, source, prior), label);
    }
    // The findings were the detail of the project. They are a parameter now.
    for (const findings of [null, 'Fix “the reset”.\nThen the rest.']) {
      const start = capacity.developmentStart({...p, detail: 'The text of a stop.'}, source, findings), old = frozen.frozenDevelopment({...p, detail: findings}, source);
      assert.equal(start.objective, old.objective, label);
      same(start.evidence, old.evidence, label);
    }
    const verified = {...p, preview: {url: 'https://pilot.example/board', headSha: HEAD, browserAcceptance: {passed: true, checks: [{name: 'Move', passed: true}]}}};
    assert.equal(capacity.assessmentObjective(verified, source), frozen.frozenAssessment(verified, source), label);
  }
});

test('one marker builder keeps the field order of both dispatches', () => {
  const models = {codingModel: 'coder', reviewModel: 'reviewer'}, one = {codingModel: 'gpt', reviewModel: 'gpt'};
  for (const p of every()) for (const packagePaths of [null, ['app/pilot/page.tsx']]) {
    const binding = {scopeHash: HASH, ...capacity.developmentBinding(p, packagePaths)};
    for (const [extra, given] of [[{}, {}], [{benchmarkContractHash: HASH}, {benchmarkContractHash: HASH}], [{providerExecution: true}, {providerDeadline: '2026-12-31'}]])
      assert.equal(JSON.stringify(capacity.projectMarkerContext(binding, models, extra)), frozen.frozenDispatchMarker(binding, models, given));
    assert.equal(JSON.stringify(capacity.projectMarkerContext(binding, one)), frozen.frozenNativeMarker(binding, {model: 'gpt'}));
  }
});

test('a binding names the verified head of the finished work, and a game only for a game project', () => {
  const head = 'd'.repeat(40);
  for (const [verified_sha, baseSha] of [[head, head], [null, HEAD]]) {
    const binding = capacity.developmentBinding(project({verified_sha, baseline_sha: HEAD}), null);
    assert.deepEqual([binding.baseSha, binding.baselineSha], [baseSha, HEAD]);
  }
  for (const [profile, game] of [['game', true], ['software', false]]) {
    const binding = capacity.developmentBinding(project({profile, spec: gamePlan()}), null);
    assert.deepEqual(['game' in binding, 'gameFinal' in binding], [game, game], profile);
  }
});

test('a coding start needs its approved scope and an existing milestone', () => {
  for (const over of [{spec: null}, {approved_hash: null}, {approval_hash: 'd'.repeat(64)}]) assert.throws(() => capacity.developmentStart(project(over), '', null), /^Error: Project scope not approved$/);
  assert.throws(() => capacity.developmentStart(project({milestone_index: 2}), '', null), /^Error: Approved milestone missing$/);
});

const sizes = measured => Object.fromEntries(measured.checks.map(c => [c.name, c.chars]));
// A proposed package.
const command = (p, over = {}) => ({action: 'commission_package', milestoneIndex: 0, objective: 'Build it', deliverables: ['The board'], interfaces: [], acceptance: ['It moves'], paths: ['app/pilot/page.tsx'], dependencies: [],
  tokens: 1000, ceilingMicrousd: 1000, deadline: '2026-12-31T00:00:00Z', maxAttempts: 2, workerId: p.id, writerId: p.id, reviewerId: p.id, tasks: {development: {instruction: 'Write it.', paths: ['app/pilot/page.tsx']}}, ...over});
test('a start is measured with its own text, and a coding start also with its prepared input and its marker', async () => {
  for (const p of every()) {
    const calls = [], queued = {contract: packageContract(p.spec, {milestoneIndex: p.milestone_index, objective: 'Build', deliverables: ['The board'], paths: ['app/pilot/page.tsx']}), instruction: 'Write the board.\nKeep it.', paths: ['app/pilot/page.tsx']};
    const state = {calls, ...(p.organization_version ? {package: queued} : {})}, db = measuring({}, p, state), start = capacity.developmentStart(p, 'SOURCE', 'One finding');
    const measured = await capacity.measureStart(db, p, 'development', start.objective, start.evidence), goal = p.organization_version ? startGoal(start.objective, queued.contract, p.milestone_index) : start.objective;
    assert.deepEqual(calls, [{p_project: p.id, p_kind: 'development', p_objective: start.objective, p_evidence: start.evidence ?? {}, p_command: null, p_milestone: null}]);
    assert.deepEqual([measured.version, measured.fits], [1, true]);
    assert.deepEqual(measured.checks.map(c => [c.name, c.limit, c.milestone]), [['development.objective', 12000, p.milestone_index + 1], ['development.evidence', 30000, p.milestone_index + 1],
      ...(p.organization_version ? [['development.input', 16000, p.milestone_index + 1]] : []), ['development.marker', 32000, p.milestone_index + 1]]);
    const size = sizes(measured);
    assert.deepEqual([size['development.objective'], size['development.evidence']], [[...goal].length, [...jsonbText(start.evidence ?? {})].length]);
    if (p.organization_version) assert.equal(size['development.input'], [...developmentInput(queued.instruction, goal)].length);
    // The marker of a dispatch with the longest model names and a benchmark contract, over the binding the start gets.
    const widest = {...capacity.projectMarkerContext(capacity.developmentBinding(p, p.organization_version ? queued.paths : null), {codingModel: 'm'.repeat(40), reviewModel: 'm'.repeat(40)}, {benchmarkContractHash: '0'.repeat(64)})};
    assert.equal(size['development.marker'], projectMarkerBytes(widest));
    assert.ok(projectMarkerBytes(capacity.projectMarkerContext(capacity.developmentBinding(p, p.organization_version ? queued.paths : null), {codingModel: 'gpt-5.3-codex-mini', reviewModel: 'gpt-5.3-codex-max'}, {providerExecution: true})) <= size['development.marker']);
  }
  for (const kind of ['research', 'specification', 'assessment']) {
    const p = project({phase: kind}), measured = await capacity.measureStart(measuring({}, p), p, kind, 'Text', {a: [1, 2]});
    assert.deepEqual(measured.checks.map(c => c.name), [kind + '.objective', kind + '.evidence']);
    assert.ok(measured.checks.every(c => c.milestone === undefined));
  }
});

test('a start one character over a limit does not fit', async () => {
  for (const [kind, part, limit] of [['research', 'objective', 12000], ['assessment', 'evidence', 30000], ['development', 'objective', 9000]]) {
    const p = project({phase: kind}), state = kind === 'development' ? {agentLimit: limit} : {}, db = measuring({}, p, state);
    const empty = sizes(await capacity.measureStart(db, p, kind, '', {fill: ''}))[`${kind}.${part}`];
    for (const over of [0, 1]) {
      const fill = 'x'.repeat(limit - empty + over), measured = await capacity.measureStart(db, p, kind, part === 'objective' ? fill : '', {fill: part === 'evidence' ? fill : ''});
      assert.deepEqual([measured.fits, sizes(measured)[`${kind}.${part}`]], [over === 0, limit + over], `${kind} ${part}`);
    }
  }
  // The prepared input of a coding agent has the limit of that agent.
  const p = project({organization_version: 1}), queued = {contract: packageContract(p.spec, command(p)), instruction: 'Write it.', paths: ['app/pilot/page.tsx']};
  const input = sizes(await capacity.measureStart(measuring({}, p, {package: queued}), p, 'development', 'Text', {}))['development.input'];
  for (const over of [0, 1]) {
    const measured = await capacity.measureStart(measuring({}, p, {package: queued, inputLimit: input - over}), p, 'development', 'Text', {});
    assert.deepEqual([measured.fits, measured.checks.filter(c => c.chars > c.limit)], [over === 0, over ? [{name: 'development.input', chars: input, limit: input - 1, milestone: 1}] : []]);
  }
});

test('a plan is measured as the project that is approved with it, so the approval changes no number', async () => {
  for (const p of every()) {
    const db = measuring({rpc: async () => ({data: false, error: null})}, p), approved = await capacity.planCapacity(db, {...p, detail: 'Any detail', phase: 'approval'}, p.spec);
    assert.deepEqual(approved.checks.map(c => c.name), NAMES);
    assert.ok(approved.checks.every(c => Number.isSafeInteger(c.chars) && c.chars > 0 && (c.milestone === 1 || c.milestone === 2)));
    assert.equal(approved.fits, true);
    for (const before of [{approval_hash: null, approved_hash: null, baseline_sha: null, verified_sha: null, spec: null, phase: 'specification', milestone_index: 0}, {approved_hash: null, baseline_sha: HEAD}, {milestone_index: 1, preview: {url: 'x'}}])
      assert.deepEqual(await capacity.planCapacity(measuring(db, {...p, ...before}), {...p, ...before}, p.spec), approved);
    // A package that waits already is not counted beside the room that is kept for one.
    const queued = {contract: packageContract(p.spec, command(p)), instruction: 'Write it.', paths: ['app/pilot/page.tsx']};
    assert.deepEqual(await capacity.planCapacity(measuring(db, p, {package: queued}), p, p.spec), approved);
  }
});

// What a plan of an organization project gains between its approval and a coding start.
test('a plan keeps the room its starts still need: a package, its instruction and paths, findings and growing project text', async () => {
  assert.deepEqual({...capacity.START_RESERVE}, {packageSection: 2400, instruction: 1600, findings: 600, projectText: 1000, packagePaths: 600, assessmentReceipts: 500, previewReceipt: 3200});
  for (const profile of ['software', 'game']) {
    const legacy = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()}), managed = {...legacy, organization_version: 1};
    const db = measuring({rpc: async () => ({data: false, error: null})}, legacy), source = frozen.frozenSource(legacy, organization, false), findings = 'x'.repeat(600);
    const plain = sizes(await capacity.planCapacity(db, legacy, legacy.spec)), starts = [0, 1].map(milestone_index => capacity.developmentStart({...legacy, milestone_index, baseline_sha: HEAD, verified_sha: HEAD}, source, findings));
    const longest = text => Math.max(...starts.map(start => [...text(start)].length));
    assert.equal(plain['development.objective'], longest(start => start.objective));
    assert.equal(plain['development.evidence'], longest(start => jsonbText(start.evidence ?? {})));
    assert.equal(plain['development.input'], longest(start => developmentInput('', start.objective)) + 180 + 1600);
    const known = capacity.projectMarkerContext(capacity.developmentBinding({...legacy, milestone_index: 1, verified_sha: HEAD}, null), {codingModel: 'm'.repeat(40), reviewModel: 'm'.repeat(40)}, {benchmarkContractHash: HASH});
    if (profile === 'game') assert.equal(plain['development.marker'], Math.max(projectMarkerBytes(known), projectMarkerBytes({...known, contract: legacy.spec.milestones[0].contract, gameFinal: false})));
    // The same project under an organization: its source also holds the strategy and the accepted components.
    const strategy = [...frozen.frozenSource(managed, organization, false)].length - [...source].length, held = sizes(await capacity.planCapacity(db, managed, managed.spec));
    assert.equal(held['development.objective'], plain['development.objective'] + strategy + 2400 + 1000);
    assert.equal(held['development.evidence'], plain['development.evidence']);
    assert.equal(held['development.input'], plain['development.input'] + strategy + 2400 + 1000);
    // The cumulative paths of the plan are one more member of the marker.
    const cumulative = projectMarkerBytes({cumulativePaths: managed.spec.allowedPaths}) - projectMarkerBytes({}) + ','.length;
    assert.equal(held['development.marker'], plain['development.marker'] + cumulative + 600);
    assert.equal(held['assessment.objective'], plain['assessment.objective'] + strategy + 1000);
    assert.equal(held['assessment.evidence'], plain['assessment.evidence']);
    // The room for later growth of the project text can be given, and is the only number that it changes.
    const exact = sizes(await capacity.planCapacity(db, managed, managed.spec, {projectText: 0}));
    assert.deepEqual(NAMES.map(name => held[name] - exact[name]), [1000, 0, 1000, 0, 1000, 0]);
    assert.deepEqual(sizes(await capacity.planCapacity(db, legacy, legacy.spec, {projectText: 50})), plain, 'a project without an organization has no such text');
  }
});

test('a plan names the milestone whose start comes closest to its limit', async () => {
  const p = project({spec: softwarePlan()}), db = measuring({}, p);
  p.spec.milestones[0].instruction = 'x'.repeat(3000);
  p.spec.milestones[1].contract = {...browser('Reload'), scenarios: [{name: 'y'.repeat(2500), steps: browser('x').scenarios[0].steps}]};
  const measured = await capacity.planCapacity(db, p, p.spec), at = name => measured.checks.find(c => c.name === name).milestone;
  assert.deepEqual([at('development.objective'), at('development.input'), at('development.marker')], [1, 1, 2]);
  assert.deepEqual([at('assessment.objective'), at('assessment.evidence')], [2, 2], 'the assessment follows the last milestone');
  assert.equal(measured.checks.length, 6);
});

test('the final assessment of a plan is measured with its preview, one check for each final scenario and room for the receipts of the finished work', async () => {
  for (const profile of ['software', 'game']) {
    const p = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()});
    p.spec.finalContract.scenarios.push({...p.spec.finalContract.scenarios[0], name: 'The second “scenario”'});
    const checks = p.spec.finalContract.scenarios.map(s => ({name: s.name, passed: true, detail: 'x'.repeat(100)})), size = sizes(await capacity.planCapacity(measuring({}, p), p, p.spec));
    // A project without a game carries its preview in the objective.
    const preview = {receipt: 'x'.repeat(3200), checks}, source = frozen.frozenSource(p, organization, false);
    assert.equal(size['assessment.objective'], [...frozen.frozenAssessment({...p, preview}, source)].length, profile);
    const fixed = {gameRules: p.spec.game?.rules ?? null, approvedFinalContract: p.spec.finalContract, preview: {checks}, approvedScopeHash: 'x'.repeat(64)};
    assert.equal(size['assessment.evidence'], [...jsonbText(fixed)].length + 5000 + 500, profile);
  }
});

test('a plan fits up to each of its six limits and not one character further', async () => {
  // One text of the plan that grows only with the named check, relative to the others.
  const cases = {
    'development.objective': ['software', {}, (spec, fill) => { spec.milestones[0].instruction = fill; }],
    'development.input': ['software', {inputLimit: 9000}, (spec, fill) => { spec.milestones[0].instruction = fill; }],
    'development.evidence': ['game', {}, (spec, fill) => { spec.milestones[1].instruction = fill; }, 28000],
    'development.marker': ['software', {agentLimit: 1e6, inputLimit: 1e6}, (spec, fill) => { spec.finalContract.scenarios[0].name = fill; spec.milestones[0].contract = spec.finalContract; }],
    'assessment.objective': ['game', {}, (spec, fill) => { spec.requirements = [fill]; }],
    'assessment.evidence': ['game', {}, (spec, fill) => { spec.game.rules.rules[0].description = fill; }],
  };
  for (const [name, [profile, limits, grow, start = 2000]] of Object.entries(cases)) {
    const at = async length => {
      const p = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()});
      grow(p.spec, 'x'.repeat(length));
      return (await capacity.planCapacity(measuring({}, p, limits), p, p.spec)).checks.find(c => c.name === name);
    };
    // From this length on the changed text is the one that decides the check.
    const [first, next] = [await at(start), await at(start + 1)], room = start + Math.floor((first.limit - first.chars) / (next.chars - first.chars));
    const [full, over] = [await at(room), await at(room + 1)];
    assert.ok(full.chars <= full.limit && over.chars > over.limit, `${name} ${JSON.stringify([full, over])}`);
    const p = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()});
    grow(p.spec, 'x'.repeat(room + 1));
    const measured = await capacity.planCapacity(measuring({}, p, limits), p, p.spec);
    assert.equal(measured.fits, false, name);
    assert.match(capacity.startCapacityDetail(measured), new RegExp(name.replace('.', '\\.')));
  }
});

test('a coding start that uses its reserves completely has exactly the admitted sizes', async () => {
  for (const profile of ['software', 'game']) for (const milestone_index of [0, 1]) {
    const p = project({profile, organization_version: 1, milestone_index, verified_sha: HEAD, spec: {...(profile === 'game' ? gamePlan() : softwarePlan())}});
    p.spec.milestones = [p.spec.milestones[milestone_index], p.spec.milestones[milestone_index]];
    const db = measuring({rpc: async () => ({data: false, error: null})}, p), admitted = sizes(await capacity.planCapacity(db, p, p.spec));
    // A package of 2,400 characters, an instruction of 1,600 with a long first line, 600 characters of findings, 1,000 more
    // of project text, and paths that take 600 bytes more than the paths of the plan.
    const of = fill => packageContract(p.spec, {milestoneIndex: milestone_index, objective: 'o'.repeat(fill), deliverables: [], interfaces: [], acceptance: [], paths: ['app/pilot/'], dependencies: [], tokens: 1, ceilingMicrousd: 1, deadline: 'later', maxAttempts: 1});
    const path = size => ['app/pilot/' + 'p'.repeat(size)], paths = path(600 + JSON.stringify(p.spec.allowedPaths).length - JSON.stringify(path(0)).length), queued = {contract: of(2400 - (startGoal('', of(0), milestone_index).length)), instruction: 'i'.repeat(1600), paths};
    const grown = {...organization, more: ''};
    grown.more = 'g'.repeat(1000 - (JSON.stringify(grown).length - JSON.stringify(organization).length));
    const later = load({}, async () => grown), start = later.developmentStart(p, await later.projectSource(p), 'x'.repeat(600));
    const started = sizes(await later.measureStart(measuring({}, p, {package: queued}), p, 'development', start.objective, start.evidence));
    // The marker of a game says whether the milestone is the final one, and `false` is one character longer.
    const final = name => profile === 'game' && milestone_index === 1 && name === 'development.marker' ? 1 : 0;
    for (const name of NAMES.slice(0, 4)) assert.equal(started[name] + final(name), admitted[name], `${profile} ${milestone_index} ${name}`);
  }
});

// The ways a database can fail to measure.
const failures = {
  'an error': () => ({data: null, error: {message: JSON.stringify({code: 'PGRST202', message: 'Could not find the function public.project_start_measure'})}}),
  'a lost connection': () => { throw Error('fetch failed'); },
  'no answer': () => undefined,
  'an empty answer': () => ({data: null, error: null}),
  'an answer without a size': row => ({data: {...row, evidence: {limit: 30000}}, error: null}),
  'an answer without a limit': row => ({data: {...row, objective: {...row.objective, limit: null}}, error: null}),
  'an answer without a verdict': row => ({data: {...row, fits: undefined}, error: null}),
  'an answer without the composed size': row => ({data: {...row, objective: {...row.objective, composedChars: undefined}}, error: null}),
  'an answer without the fixed size of the input': row => ({data: {...row, input: {...row.input, fixedChars: null}}, error: null}),
  'a size that is no number': row => ({data: {...row, objective: {...row.objective, chars: '12'}}, error: null}),
  'an input size that is no number': row => ({data: {...row, input: {...row.input, chars: '12'}}, error: null}),
  'a size below zero': row => ({data: {...row, objective: {...row.objective, chars: -1}}, error: null}),
  'a size that is no whole number': row => ({data: {...row, evidence: {...row.evidence, chars: 1.5}}, error: null}),
  'a verdict that contradicts the sizes': row => ({data: {...row, fits: !row.fits}, error: null}),
};
const unavailable = error => error?.name === 'StartCapacityUnavailable' && /^Start capacity could not be measured: /.test(error.message);
test('a size that is not known is never a result', async () => {
  const p = project({organization_version: 1}), start = capacity.developmentStart(p, 'SOURCE', null), proposal = command(p);
  const callers = {
    measureStart: (m, db) => m.measureStart(db, p, 'development', start.objective, start.evidence),
    planCapacity: (m, db) => m.planCapacity(db, p, p.spec),
    planCapacityOfProject: (m, db) => m.planCapacityOfProject(db, p.id, p.spec),
    packageStartCapacity: (m, db) => m.packageStartCapacity(db, p, proposal),
    strategyExcess: (m, db) => m.strategyExcess(db, p, organization.strategy),
  };
  const rows = {from: () => ({select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data: p, error: null})})};
  const answering = answer => ({...rows, rpc: async (name, args) => name === 'project_start_measure' ? answer(measuredStart(p, args)) : {data: false, error: null}});
  for (const [name, call] of Object.entries(callers)) {
    for (const [failure, answer] of Object.entries(failures)) {
      const db = answering(answer);
      await assert.rejects(call(load(db), db), unavailable, `${name}: ${failure}`);
    }
    if (name === 'measureStart') continue;
    // The strategy of the project or the kind of its trial cannot be read.
    const fine = answering(row => ({data: row, error: null}));
    await assert.rejects(call(load(fine, async () => { throw Error('Project management direction unavailable'); }), fine), unavailable, `${name}: strategy`);
    const unknown = {...fine, rpc: async (called, args) => called === 'project_provider_mode' ? {data: null, error: {message: 'timeout'}} : fine.rpc(called, args)};
    await assert.rejects(call(load(unknown), unknown), unavailable, `${name}: trial`);
    await call(load(fine), fine);
  }
  for (const read of [async () => ({data: null, error: null}), async () => ({data: null, error: {message: 'timeout'}}), async () => ({data: p, error: {message: 'timeout'}}), async () => { throw Error('fetch failed'); }]) {
    const db = {...answering(sized => ({data: sized, error: null})), from: () => ({select() { return this; }, eq() { return this; }, maybeSingle: read})};
    await assert.rejects(load(db).planCapacityOfProject(db, p.id, p.spec), unavailable, 'the project row');
  }
  // The coding instruction of a proposed package has no size.
  const unnamed = answering(row => ({data: {...row, input: {...row.input, chars: null}}, error: null}));
  await assert.rejects(load(unnamed).packageStartCapacity(unnamed, p, proposal), unavailable, 'the instruction of a package');
  const message = await capacity.measureStart(answering(failures['an error']), p, 'development', '', {}).catch(error => error.message);
  assert.equal(message, 'Start capacity could not be measured: Could not find the function public.project_start_measure', 'the reason of the database is readable');
  const long = await capacity.measureStart(answering(() => ({data: null, error: {message: 'm'.repeat(5000)}})), p, 'development', '', {}).catch(error => error.message);
  assert.equal(long, 'Start capacity could not be measured: ' + 'm'.repeat(400), 'and leaves room for what a caller adds');
});

test('the boundary of a provider trial is part of the measured text, and only an organization project is asked for it', async () => {
  for (const [organization_version, trial, grows] of [[1, true, true], [1, false, false], [0, true, false]]) {
    const p = project({organization_version}), asked = [], db = measuring({rpc: async name => { asked.push(name); return {data: trial, error: null}; }}, p);
    const measured = sizes(await capacity.planCapacity(db, p, p.spec)), plain = sizes(await capacity.planCapacity(measuring({rpc: async () => ({data: false, error: null})}, p), p, p.spec));
    assert.equal(measured['development.objective'] - plain['development.objective'], grows ? frozen.frozenSource(p, organization, true).length - frozen.frozenSource(p, organization, false).length : 0);
    assert.deepEqual(asked, organization_version ? ['project_provider_mode'] : []);
  }
});

// ---------------------------------------------------------------------------
// The findings of a repair
// ---------------------------------------------------------------------------
const repair = async (p, findings, state = {}) => {
  const db = measuring({}, p, state), source = 'SOURCE', compose = text => capacity.developmentStart(p, source, text), at = start => capacity.measureStart(db, p, 'development', start.objective, start.evidence);
  const text = capacity.packFindings(p, findings, await at(compose('')));
  return {text, measured: await at(compose(text)), fits: async other => (await at(compose(other))).fits};
};
test('findings that fit are all listed, whole and in their order', async () => {
  for (const profile of ['software', 'game']) {
    const {text, measured} = await repair(project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()}), ['The reset “fails”.', 'Row 2\nis cut.', 'No focus ring.']);
    assert.equal(text, 'TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n1. The reset “fails”.\n2. Row 2\nis cut.\n3. No focus ring.');
    assert.equal(measured.fits, true);
  }
});
test('findings that do not fit are left out whole and counted, and the start still fits', async () => {
  // Quotes and line breaks take two characters in the evidence of a game and one in the objective of other software.
  const long = 'quote " and\nline '.repeat(300), findings = ['First.', long, 'Third.', long, long, 'Last.'];
  for (const [profile, field, limit] of [['game', 'instruction', 30000], ['software', 'instruction', 12000]]) for (const extra of [0, 1, 2, 7, 40]) {
    const p = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()}), name = profile === 'game' ? 'development.evidence' : 'development.objective';
    const used = sizes((await repair(p, ['x'])).measured)[name];
    // Room for one long finding and the short ones, but not for two.
    p.spec.milestones[0][field] += 'z'.repeat(limit - used - (profile === 'game' ? 1.5 : 1) * long.length - 1200 + extra);
    const {text, measured, fits} = await repair(p, findings);
    assert.equal(measured.fits, true);
    assert.equal(text, `TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n1. First.\n2. ${long}\n3. Third.\n6. Last.\n`
      + '2 of 6 findings are not shown, because this start has no room for them. The complete list is saved with the repair.');
    assert.equal(await fits(text + '\n4. ' + long), false, 'the next finding had no room');
  }
});
test('the room for findings is used to the last character', async () => {
  for (const profile of ['game', 'software']) {
    const name = profile === 'game' ? 'development.evidence' : 'development.objective', limit = profile === 'game' ? 30000 : 12000;
    const crowded = async findings => {
      const p = project({profile, spec: profile === 'game' ? gamePlan() : softwarePlan()});
      for (const _start of ['with its game', 'with a cited game']) p.spec.milestones[0].instruction += 'z'.repeat(limit - sizes((await repair(p, findings)).measured)[name]);
      return p;
    };
    // Quotes, a line break and a character of two units in JavaScript. The second finding is longer than the sentence on what is not shown.
    const long = 'a "b" \u{1F3B2}\n'.repeat(40).trim();
    for (const findings of [['First.', long], ['First.', 'Second.'], [long]]) {
      const p = await crowded(findings), full = await repair(p, findings);
      assert.deepEqual([full.measured.fits, sizes(full.measured)[name]], [true, limit], `${profile}: a complete list that fits is shown complete`);
      assert.ok(full.text.endsWith('Fix these findings:\n' + findings.map((finding, i) => `${i + 1}. ${finding}`).join('\n')));
    }
    // The same holds for the findings that are shown beside one that never fits.
    const some = ['First.', 'x'.repeat(40000), 'Third.'], part = await repair(await crowded(some), some);
    assert.deepEqual([part.measured.fits, sizes(part.measured)[name]], [true, limit]);
    assert.match(part.text, /Fix these findings:\n1\. First\.\n3\. Third\.\n1 of 3 findings are not shown/);
    const p = await crowded(['First.', long]);
    p.spec.milestones[0].instruction += 'z';
    const less = await repair(p, ['First.', long]);
    assert.equal(less.measured.fits, true);
    assert.match(less.text, /Fix these findings:\n1\. First\.\n1 of 2 findings are not shown/);
    // Not one finding fits: the start is measured with the shortest one, so that it stops by name and never starts without them.
    p.spec.milestones[0].instruction += 'z'.repeat(long.length + 200);
    const none = await repair(p, ['longer finding', 'one', 'another finding']);
    assert.equal(none.measured.fits, false);
    assert.match(none.text, /Fix these findings:\n2\. one\n2 of 3 findings are not shown/);
  }
});
test('the prepared input of a coding agent also bounds the findings', async () => {
  const p = project({organization_version: 1}), queued = {contract: packageContract(p.spec, {milestoneIndex: 0, objective: 'Build'}), instruction: 'Write the board.', paths: ['app/pilot/page.tsx']};
  const {text, measured} = await repair(p, ['Short.', 'x'.repeat(3000)], {package: queued, inputLimit: 4000});
  assert.equal(measured.fits, true);
  assert.match(text, /\n1\. Short\.\n1 of 2 findings are not shown/);
});

// ---------------------------------------------------------------------------
// The causes a management command is told
// ---------------------------------------------------------------------------
test('a proposed package is measured with its own section, instruction and paths, and compared with the start without it', async () => {
  for (const profile of ['software', 'game']) {
    const p = project({profile, organization_version: 1, milestone_index: 1, spec: profile === 'game' ? gamePlan() : softwarePlan()}), calls = [], proposal = command(p), db = measuring({rpc: async () => ({data: false, error: null})}, p, {calls});
    const {proposed, without} = await capacity.packageStartCapacity(db, p, proposal), at = {...p, milestone_index: 0};
    const start = capacity.developmentStart(at, frozen.frozenSource(p, organization, false), 'x'.repeat(600)), goal = startGoal(start.objective, packageContract(p.spec, proposal), 0);
    assert.deepEqual(calls, [{p_project: p.id, p_kind: 'development', p_objective: start.objective, p_evidence: start.evidence ?? {}, p_command: proposal, p_milestone: null}], 'one measurement, of the milestone of the package');
    assert.deepEqual([proposed, without].map(c => [c.fits, c.checks.map(x => x.name).join()]), [[true, NAMES.slice(0, 4).join()], [true, NAMES.slice(0, 4).join()]]);
    assert.deepEqual([sizes(proposed)['development.objective'], sizes(without)['development.objective']], [[...goal].length, [...start.objective].length]);
    assert.deepEqual([sizes(proposed)['development.input'], sizes(without)['development.input']], [[...developmentInput('Write it.', goal)].length, [...developmentInput('', start.objective)].length + 180]);
    assert.ok(proposed.checks.every(c => c.milestone === 1));
    const models = [{codingModel: 'm'.repeat(40), reviewModel: 'm'.repeat(40)}, {benchmarkContractHash: HASH}];
    assert.equal(sizes(proposed)['development.marker'], projectMarkerBytes(capacity.projectMarkerContext(capacity.developmentBinding(at, ['app/pilot/page.tsx']), ...models)));
  }
});
test('the refusal of a package names the numbers and the text that causes them', async () => {
  const p = project({organization_version: 1}), db = measuring({rpc: async () => ({data: false, error: null})}, p);
  const large = await capacity.packageStartCapacity(db, p, command(p, {deliverables: ['d'.repeat(11000)]}));
  assert.deepEqual([large.proposed.fits, large.without.fits], [false, true]);
  assert.match(capacity.packageCapacityReason(large), /^Start capacity exceeded: development\.objective 1\d,\d{3} of 12,000 characters \(\d{1,3}(,\d{3})? over, milestone 1\)\. The proposed package causes this: the same start fits without it\./);
  const grown = load({}, async () => ({...organization, more: 'm'.repeat(11000)})), text = await grown.packageStartCapacity(db, p, command(p));
  assert.deepEqual([text.proposed.fits, text.without.fits], [false, false]);
  const reason = grown.packageCapacityReason(text);
  assert.match(reason, /^Start capacity exceeded: development\.objective 1\d,\d{3} of 12,000 characters \(\d{1,3}(,\d{3})? over, milestone 1\)\. The project text causes this, not the package/);
  assert.match(reason, /Any other manager reports this with an exception, reason "resources"\./);
  // The numbers are those of the start without the package: they are what the project text has to lose.
  const over = sizes(text.without)['development.objective'] - 12000;
  assert.ok(reason.includes(`(${over.toLocaleString('en-US')} over, milestone 1)`));
});
test('a plan command is refused only for starts that fit without it', async () => {
  const long = {...organization.strategy, direction: 'd'.repeat(11000)}, answers = {rpc: async () => ({data: false, error: null})};
  for (const approved of [false, true]) {
    const p = project({organization_version: 1, ...(approved ? {} : {phase: 'research', spec: null, approval_hash: null, approved_hash: null, baseline_sha: null})}), db = measuring(answers, p);
    const calls = [];
    assert.equal(await capacity.strategyExcess(measuring(answers, p, {calls}), p, organization.strategy), null, 'a short strategy fits');
    assert.equal(calls.length, 3, 'and is not compared with the starts without it');
    const excess = await capacity.strategyExcess(db, p, long);
    assert.equal(excess.fits, false);
    assert.ok(excess.checks.length > 0 && excess.checks.every(c => c.chars > c.limit));
    // The plan is still to be written only before the approval. The text for a follow-up project is the longer one.
    assert.deepEqual(excess.checks.filter(c => c.name === 'specification.objective').map(c => c.chars),
      approved ? [] : [[...frozen.frozenSpecification(p, frozen.frozenSource(p, {...organization, strategy: long}, false), true)].length]);
    assert.match(capacity.strategyCapacityReason(excess), /^Start capacity exceeded: .*The plan command causes this: every later start repeats its purpose, direction, outcomes, milestones and organizations/);
    // An outcome that leaves no room by itself is not the fault of the command.
    const crowded = {...p, objective: 'o'.repeat(12000)};
    assert.equal(await capacity.strategyExcess(measuring(answers, crowded), crowded, long), null);
  }
  // Milestones that are finished start no more.
  const p = project({organization_version: 1, milestone_index: 1}), size = 5000;
  p.spec.milestones[0].instruction = 'i'.repeat(size);
  const strategy = {...organization.strategy, direction: 'd'.repeat(4500)};
  assert.equal(await capacity.strategyExcess(measuring(answers, p), p, strategy), null);
  assert.equal((await capacity.strategyExcess(measuring(answers, {...p, milestone_index: 0}), {...p, milestone_index: 0}, strategy)).fits, false);
  // After the last milestone the final assessment and a repair of the last milestone still repeat it.
  assert.equal((await capacity.strategyExcess(measuring(answers, {...p, milestone_index: 2}), {...p, milestone_index: 2}, long)).fits, false);
  // The command itself uses the room of an approved plan. A plan that is still to be approved keeps room for later growth.
  for (const [approved_hash, growth] of [[HASH, 0], [null, 1000]]) {
    const at = project({organization_version: 1, approved_hash}), known = measuring(answers, at);
    const {checks} = await capacity.planCapacity(known, at, at.spec, {projectText: growth}), room = Math.min(...checks.filter(c => /objective|input/.test(c.name)).map(c => c.limit - c.chars));
    const longer = by => ({...organization.strategy, direction: organization.strategy.direction + 'd'.repeat(by)});
    assert.equal(await capacity.strategyExcess(known, at, longer(room)), null, 'growth ' + growth);
    assert.deepEqual((await capacity.strategyExcess(known, at, longer(room + 1))).checks.map(c => c.chars - c.limit), [1], 'growth ' + growth);
  }
});

// ---------------------------------------------------------------------------
// The texts and the channels they pass
// ---------------------------------------------------------------------------
const over = {version: 1, fits: false, checks: NAMES.map((name, i) => ({name, chars: [12001, 143370, 116000, 131758, 112000, 124000][i], limit: [12000, 30000, 16000, 32000, 12000, 24000][i], milestone: 6}))};
test('the detail names every check over its limit with its numbers, and nothing that fits', () => {
  assert.equal(capacity.START_CAPACITY_PREFIX, 'Start capacity exceeded: ');
  const mixed = {version: 1, fits: false, checks: [{name: 'development.objective', chars: 12000, limit: 12000, milestone: 1}, {name: 'development.evidence', chars: 43370, limit: 30000, milestone: 1}, {name: 'development.marker', chars: 41758, limit: 32000, milestone: 2}, {name: 'research.objective', chars: 12001, limit: 12000}]};
  assert.equal(capacity.startCapacityDetail(mixed), 'Start capacity exceeded: development.evidence 43,370 of 30,000 characters (13,370 over, milestone 1); development.marker 41,758 of 32,000 bytes (9,758 over, milestone 2); research.objective 12,001 of 12,000 characters (1 over).');
  assert.ok(capacity.startCapacityDetail({...over, checks: Array.from({length: 60}, () => over.checks[1])}).length <= 1500);
  assert.equal(capacity.startCapacityDetail({version: 1, fits: false, checks: []}), 'Start capacity exceeded: the measured start does not fit its limits.');
});
test('the numbers of all six checks survive the shortest channel they pass', () => {
  const detail = capacity.startCapacityDetail(over);
  // The mission worker saves this much of the text that says why a job stopped.
  const cuts = [...readFileSync('lib/missions/worker.ts', 'utf8').matchAll(/^\s*const (?:detail|stopDetail)=.*\.slice\(0,(\d+)\)/gm)].map(found => Number(found[1])), mission = Math.min(...cuts);
  assert.ok(cuts.length > 0);
  assert.equal(detail.slice(0, mission), detail, `${detail.length} characters`);
  for (const check of over.checks) assert.ok(detail.slice(0, mission).includes(`${check.name} ${check.chars.toLocaleString('en-US')} of ${check.limit.toLocaleString('en-US')} `), check.name);
  assert.ok(capacity.startCapacityFeedback(over).startsWith(detail + ' '), 'the writer reads the numbers first');
});
test('no text for the writer reads as a limit of words or as a request for an audit', () => {
  const {measureDeliverable} = modules()('@/lib/missions/review-length');
  assert.notEqual(measureDeliverable('Write a report in at most 700 words.', 'x').wordLimit, null, 'the reader of word limits works');
  for (const p of every()) {
    const objective = capacity.specificationObjective(p, frozen.frozenSource(p, organization, false), false) + capacity.startCapacityStatement(p.profile);
    assert.equal(measureDeliverable(objective, 'x').wordLimit, null);
    assert.doesNotMatch(capacity.startCapacityStatement(p.profile), /audit|words/i);
  }
  for (const text of [capacity.startCapacityFeedback(over), capacity.startCapacityDetail(over)]) { assert.equal(measureDeliverable(text, 'x').wordLimit, null); assert.doesNotMatch(text, /\bwords\b/i); }
});
test('the statement for a writer names the limits that are enforced', () => {
  const game = capacity.startCapacityStatement('game'), software = capacity.startCapacityStatement('software');
  for (const [text, limits] of [[game, ['24,000 characters']], [software, ['12,000 characters']]]) for (const limit of limits) assert.ok(text.includes(limit), limit);
  assert.doesNotMatch(game, /30,000|32,000|bytes/);
  assert.ok(game.startsWith('\n\nSIZE OF THE PLAN: ') && software.startsWith('\n\nSIZE OF THE PLAN: '));
  assert.notEqual(game, software);
});
test('the shared module needs neither the project worker nor a mission module to load', () => {
  const seen = new Set(), visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, name] of readFileSync(file, 'utf8').matchAll(/^import (?!type )[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
      const path = name.startsWith('@/') ? name.slice(2) : name.startsWith('.') ? join(dirname(file), name) : null;
      if (path && !/\.(mjs|json)$/.test(path)) visit(path + '.ts');
    }
  };
  visit('lib/projects/start-capacity.ts');
  assert.ok(seen.has('lib/projects/contract.ts') && seen.has('lib/projects/game-evidence.ts'), 'the imports are followed');
  assert.deepEqual([...seen].filter(file => file.startsWith('lib/missions/') || /^lib\/projects\/(worker|organization)\.ts$/.test(file)), []);
});
