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
import {describeProfiles} from '../scripts/project-perception.mjs';
import {MATRIX_PROFILES, VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';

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
const planOf = profile => profile === 'game' ? gamePlan() : softwarePlan();
const every = function* () {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) for (const milestone_index of [0, 1]) for (const verified_sha of [null, HEAD])
    yield project({profile, organization_version, milestone_index, verified_sha, spec: planOf(profile)});
};
const same = (actual, expected, what) => { assert.equal(JSON.stringify(actual), JSON.stringify(expected), what); assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), JSON.parse(JSON.stringify(expected ?? null)), what); };

// The plan of a project with a management organization has one increment, because one package carries its whole contract. Every other text is the old one.
const SEVERAL = 'Use the fewest necessary cumulative coding milestones (one to six); prefer one complete increment when sufficient.', ONE = 'Use exactly one coding milestone that delivers the complete outcome; its contract is the finalContract.';
const specificationText = (p, source, prior, trial = false) => {
  const old = frozen.frozenSpecification(p, source, prior);
  assert.equal(old.split(SEVERAL).length, 2);
  return p.organization_version === 1 && !trial ? old.replace(SEVERAL, ONE) : old;
};

test('the shared builders compose every start exactly as it was composed before', async () => {
  for (const p of every()) {
    const label = `${p.profile} ${p.organization_version} ${p.milestone_index} ${p.verified_sha}`;
    for (const trial of [false, true]) assert.equal(await capacity.projectSource(p, trial), frozen.frozenSource(p, organization, trial), label);
    const source = frozen.frozenSource(p, organization, false);
    for (const prior of [null, {id: 'predecessor'}]) {
      assert.equal(capacity.researchObjective(p, source, Boolean(prior)), frozen.frozenResearch(p, source, prior), label);
      for (const trial of [false, true]) { const text = frozen.frozenSource(p, organization, trial); assert.equal(capacity.specificationObjective(p, text, Boolean(prior)), specificationText(p, text, prior, trial), label); }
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

test('a coding start cites the plan of every project, so its text is the same for a short plan and for the longest one', () => {
  for (const profile of ['software', 'game']) {
    const p = project({profile, spec: planOf(profile)}), short = capacity.developmentStart(p, 'SOURCE', null), long = structuredClone(p), text = name => `<${name}> ` + 'x'.repeat(200);
    Object.assign(long.spec, {summary: text('summary'), requirements: Array.from({length: 30}, () => text('requirement')), allowedPaths: Array.from({length: 12}, () => `app/${text('path')}/`)});
    Object.assign(long.spec.milestones[0], {title: text('title'), instruction: text('instruction'), contract: {path: '/pilot', scenarios: [{name: text('scenario'), steps: Array.from({length: 100}, () => ({action: 'expectText', selector: '#state', value: text('step')}))}]}});
    const start = capacity.developmentStart(long, 'SOURCE', text('finding'));
    assert.equal(start.objective, short.objective, profile);
    // The evidence holds the milestone once, the summary only where no game says what is built, and of the browser contract
    // the hash and the names.
    const held = name => JSON.stringify(start.evidence).split(`<${name}>`).length - 1;
    assert.deepEqual(['title', 'instruction', 'scenario', 'finding', 'requirement', 'path', 'summary', 'step'].map(held), [1, 1, 1, 1, 30, 12, profile === 'game' ? 0 : 1, 0], profile);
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
  assert.deepEqual({...capacity.START_RESERVE}, {packageSection: 2400, instruction: 1600, findings: 600, projectText: 1000, packagePaths: 600, assessmentReceipts: 500});
  for (const profile of ['software', 'game']) {
    const legacy = project({profile, spec: planOf(profile)}), managed = {...legacy, organization_version: 1};
    const db = measuring({rpc: async () => ({data: false, error: null})}, legacy), source = frozen.frozenSource(legacy, organization, false), findings = 'x'.repeat(600);
    const plain = sizes(await capacity.planCapacity(db, legacy, legacy.spec)), starts = [0, 1].map(milestone_index => capacity.developmentStart({...legacy, milestone_index, baseline_sha: HEAD, verified_sha: HEAD}, source, findings));
    const longest = text => Math.max(...starts.map(start => [...text(start)].length));
    assert.equal(plain['development.objective'], longest(start => start.objective));
    assert.equal(plain['development.evidence'], longest(start => jsonbText(start.evidence ?? {})));
    assert.equal(plain['development.input'], longest(start => developmentInput('', start.objective)) + 180 + 1600);
    const known = capacity.projectMarkerContext(capacity.developmentBinding({...legacy, milestone_index: 1, verified_sha: HEAD}, null), {codingModel: 'm'.repeat(40), reviewModel: 'm'.repeat(40)}, {benchmarkContractHash: HASH});
    const first = {...known, contract: legacy.spec.milestones[0].contract, ...(profile === 'game' ? {gameFinal: false} : {})};
    assert.equal(plain['development.marker'], Math.max(projectMarkerBytes(known), projectMarkerBytes(first)));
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
  assert.deepEqual([at('development.evidence'), at('development.marker')], [1, 2]);
  assert.deepEqual([at('development.objective'), at('development.input')], [1, 1], 'the text of a start has the same length for every milestone');
  assert.deepEqual([at('assessment.objective'), at('assessment.evidence')], [2, 2], 'the assessment follows the last milestone');
  assert.equal(measured.checks.length, 6);
  // A milestone that is finished starts no more, so its size stops nothing.
  p.spec.milestones[0].instruction = 'x'.repeat(30000);
  const from = async index => (await capacity.planCapacity(db, p, p.spec, {from: index})).checks.filter(c => c.name === 'development.evidence').map(c => [c.milestone, c.chars > c.limit]);
  assert.deepEqual([await from(undefined), await from(0), await from(1)], [[[1, true]], [[1, true]], [[2, false]]]);
});

test('the final assessment of a plan is measured with one check for each final scenario and room for the receipts of the finished work', async () => {
  for (const profile of ['software', 'game']) {
    const p = project({profile, spec: planOf(profile)});
    p.spec.finalContract.scenarios.push({...p.spec.finalContract.scenarios[0], name: 'The second “scenario”'});
    const checks = p.spec.finalContract.scenarios.map(s => ({name: s.name, passed: true, detail: 'x'.repeat(100)})), size = sizes(await capacity.planCapacity(measuring({}, p), p, p.spec));
    // The preview of every project stands in the evidence only.
    const verified = {...p, preview: {receipt: 'x'.repeat(3200), checks}};
    assert.equal(size['assessment.objective'], [...frozen.frozenAssessment(p, frozen.frozenSource(p, organization, false))].length, profile);
    assert.deepEqual(sizes(await capacity.planCapacity(measuring({}, verified), verified, p.spec)), size, profile);
    const fixed = {gameRules: p.spec.game?.rules ?? null, approvedFinalContract: p.spec.finalContract, preview: {checks}, approvedScopeHash: 'x'.repeat(64)};
    assert.equal(size['assessment.evidence'], [...jsonbText(fixed)].length + 5000 + 500, profile);
  }
});

// Each check is named in the contract, in the published preview and in the receipt of the candidate.
test('a plan that is admitted at its limit can be assessed and reported, however long the names of its checks are', async () => {
  const load = modules(), {projectAssessmentEvidence, assessmentRequestEvidence, jsonbTextSize} = load('@/lib/projects/game-evidence'), {digest} = load('@/lib/projects/contract');
  const {encodeDevelopmentPackageEvidence} = load('@/lib/missions/development-package-evidence'), seen = new Set();
  // A quotation mark in a name takes two characters of the evidence.
  for (const profile of ['software', 'game']) for (const [scenarios, length, letter] of [[3, 20, 'n'], [17, 150, 'n'], [20, 105, 'n'], [20, 200, 'n'], [10, 200, '"']]) {
    const label = `${profile}, ${scenarios} checks named with ${length} characters ${letter}`, spec = planOf(profile);
    const contract = {path: '/pilot', scenarios: Array.from({length: scenarios}, (_, i) => ({name: `Check ${i + 1} `.padEnd(length, letter), steps: [{action: 'click', selector: '#move'}, {action: 'expectText', selector: '#state', value: 'Moved'}]}))};
    Object.assign(spec, {finalContract: contract, milestones: Array.from({length: 6}, (_, i) => ({title: `Part ${i + 1}`, instruction: 'Build this part', contract}))});
    const p = project({profile, spec}), admitted = async () => (await capacity.planCapacity(measuring({}, p), p, spec)).checks.find(c => c.name === 'assessment.evidence'), {chars, limit} = await admitted();
    const last = contract.scenarios[0].steps[1], fill = 'x'.repeat(limit - chars);
    if (profile === 'game') spec.game.rules.rules[0].description += fill; else last.value += fill;
    assert.equal((await admitted()).chars, 24000, label);
    // The finished work with receipts as long as they get: every check passed twice, the captures of the deployed screens,
    // an address with the longest host name, every milestone after a failed run, and a saved review of all screens.
    const url = `https://${'pilot-'.repeat(11).slice(0, 63)}.example.app/pilot`, contractHash = digest(contract), checkedAt = '2026-12-01T22:53:06.809Z', deployment = {url, headSha: HEAD, statusId: 23244719239, deploymentId: 8091471281};
    const checks = contract.scenarios.map(s => ({name: s.name, passed: true, detail: `Approved rendered application assertions passed in ${describeProfiles(MATRIX_PROFILES)}`}));
    const visualAcceptance = {...deployment, version: 1, passed: true, projectId: p.id, contractHash, checkedAt, independentReviewRequired: true, profiles: VISUAL_PROFILES.map(screen => ({...screen, passed: true, issues: [], controlsInspected: 24, screenshot: {file: `${screen.id}.jpg`, bytes: 187654, sha256: HASH, mimeType: 'image/jpeg'}}))};
    const finished = {...p, phase: 'assessment', milestone_index: 6, verified_sha: HEAD, preview: {...deployment, provider: 'hosting', immutable: true, browserAcceptance: {...deployment, version: 1, passed: true, projectId: p.id, contractHash, checkedAt, checks, visualAcceptance}}};
    const history = [{phase: 'research', index: 0, status: 'completed'}, {phase: 'specification', index: 0, status: 'completed'}, ...Array.from({length: 12}, (_, i) => ({phase: 'development', index: i >> 1, status: i % 2 ? 'completed' : 'blocked', head: String(i).padStart(40, '0')}))];
    for (const text of [160, 1200]) {
      const review = {version: 1, projectId: p.id, headSha: HEAD, contractHash, manifestHash: HASH, passed: true, previousHeadSha: BASE, profiles: VISUAL_PROFILES
        .map(({id}) => ({id, screenshotSha256: HASH, reviewImageSha256: HASH, previousScreenshotSha256: HASH, passed: true, findings: 'r'.repeat(text), comparison: {regression: false, findings: 'r'.repeat(text)}}))};
      const outcome = {head: HEAD, taskId: randomUUID(), verification: {pullRequest: 'https://pilot.example/pull/42', observedHeadSha: HEAD, testedHeadSha: HEAD, reviewedHeadSha: HEAD, baseSha: BASE,
        projectAcceptance: {version: 1, projectId: p.id, contractHash, headSha: HEAD, passed: true, checks}, visualReview: review, changedFiles: Array.from({length: 8}, (_, i) => ({path: `app/pilot/part-${i}.tsx`, status: 'added', additions: 40, deletions: 0, patch: '+'.repeat(900)}))}};
      const evidence = projectAssessmentEvidence(finished, history, outcome), {verification} = evidence.finalIntegratedEvidence, acceptance = outcome.verification.projectAcceptance;
      assert.ok(jsonbTextSize(evidence) <= 29000, `${label}: ${jsonbTextSize(evidence)}`);
      assert.deepEqual([evidence.approvedFinalContract, evidence.preview, evidence.gameRules], [contract, finished.preview, spec.game?.rules], label);
      // Only where both lists of the same passed checks have no room does the one of the deployed page stand for both.
      const both = {...evidence, finalIntegratedEvidence: {...evidence.finalIntegratedEvidence, verification: {...verification, projectAcceptance: acceptance, changedFiles: []}}}, once = jsonbTextSize(both) > 29000;
      assert.deepEqual(verification.projectAcceptance, once ? {...acceptance, checks: `All ${scenarios} checks of approvedFinalContract passed on the pull request. preview.browserAcceptance.checks names each of them as it passed again on the deployed page; the list of the pull request stays saved with its task.`} : acceptance, label);
      if (once) {
        // Not for a check that failed or is another one, and not for a receipt that the database compares.
        const whole = {...outcome.verification, reviewSettlement: {receiptId: randomUUID()}}, other = {...acceptance, checks: checks.with(1, {...checks[1], name: checks[1].name.replace('Check', 'Other')})}, failed = {...finished, preview: {...finished.preview, browserAcceptance: {...finished.preview.browserAcceptance, checks: checks.with(1, {...checks[1], passed: false})}}};
        for (const [saved, verified] of [[finished, whole], [finished, {...outcome.verification, projectAcceptance: other}], [failed, outcome.verification]])
          assert.throws(() => projectAssessmentEvidence(saved, history, {...outcome, verification: verified}), /exceed the pre-approved assessment envelope/, label);
      }
      const requested = await assessmentRequestEvidence(evidence, p.id, async () => [{kind: 'development', binding: {projectId: p.id, scopeHash: HASH, contractHash}, outcome}]);
      assert.deepEqual(requested.finalIntegratedEvidence.verification.visualReview, review, label);
      // Its start has the longest objective, and a lead that says a lot about the report.
      const request = {objective: 'o'.repeat(12000), projectPhase: 'assessment', projectEvidence: requested, assignment: 'a'.repeat(3000), evidence: []}, report = encodeDevelopmentPackageEvidence(request, 'assessment', 48000);
      assert.ok(JSON.stringify(report).length <= 48000, `${label}: ${JSON.stringify(report).length}`);
      assert.ok(JSON.stringify(request).length <= 96000, label);
      seen.add(`${profile} ${text} ${report === request}`).add(`${profile} ${scenarios} ${letter} ${once ? 'one list' : 'both lists'}`);
    }
  }
  assert.deepEqual([...seen].sort(), ['game', 'software'].flatMap(profile => [`${profile} 10 " one list`, `${profile} 1200 false`, `${profile} 160 true`, `${profile} 17 n one list`, `${profile} 20 n one list`, `${profile} 3 n both lists`]), 'Only a review with unusually long texts shortens the request for the report');
});

test('a plan fits up to each of its six limits and not one character further', async () => {
  // One text that grows until the named check is over its limit, and every check that is over then. A coding start cites its
  // plan: its objective and its prepared input grow with the text of the project, its evidence and its marker with the plan.
  const cases = {
    'development.objective': [{}, (p, fill) => { p.objective = fill; }, ['development.objective', 'assessment.objective']],
    'development.evidence': [{}, (p, fill) => { p.spec.milestones[1].instruction = fill; }, ['development.evidence'], 28000],
    'development.input': [{inputLimit: 9000}, (p, fill) => { p.objective = fill; }, ['development.input']],
    'development.marker': [{}, (p, fill) => { p.spec.milestones[0].contract.scenarios[0].steps[1].value = fill; }, ['development.marker']],
    'assessment.objective': [{}, (p, fill) => { p.spec.requirements = [fill]; }, ['assessment.objective']],
    // The browser contract of other software, and the rules of a game.
    'assessment.evidence': [{}, (p, fill) => { if (p.spec.game) p.spec.game.rules.rules[0].description = fill; else { p.spec.finalContract.scenarios[0].steps[1].value = fill; p.spec.milestones[1].contract = p.spec.finalContract; } }, ['assessment.evidence']],
  };
  assert.deepEqual(Object.keys(cases), NAMES);
  for (const [name, [limits, grow, over, start = 2000]] of Object.entries(cases)) for (const profile of ['software', 'game']) {
    const measure = async length => {
      const p = project({profile, spec: planOf(profile)});
      grow(p, 'x'.repeat(length));
      return capacity.planCapacity(measuring({}, p, limits), p, p.spec);
    };
    const at = async length => (await measure(length)).checks.find(c => c.name === name);
    // From this length on the changed text is the one that decides the check.
    const [first, next] = [await at(start), await at(start + 1)], room = start + Math.floor((first.limit - first.chars) / (next.chars - first.chars));
    const [full, more] = [await at(room), await at(room + 1)];
    assert.ok(full.chars <= full.limit && more.chars > more.limit, `${name} ${profile} ${JSON.stringify([full, more])}`);
    const measured = await measure(room + 1);
    assert.equal(measured.fits, false, name);
    assert.deepEqual(measured.checks.filter(c => c.chars > c.limit).map(c => c.name), over, `${name} ${profile}`);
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

test('a plan that is not saved yet is measured in the form in which its project saves it', async () => {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) for (const trial of [false, true]) {
    const p = project({profile, organization_version, phase: 'specification', spec: null, approval_hash: null, approved_hash: null}), plan = planOf(profile), calls = [];
    const source = frozen.frozenSource(p, organization, trial), one = organization_version === 1 && !trial, label = `${profile} ${organization_version} ${trial}`;
    const saved = capacity.planToSave(p, source, plan);
    assert.deepEqual(saved.milestones.map(m => [m.title, m.contract]), one ? [[plan.name, plan.finalContract]] : plan.milestones.map(m => [m.title, m.contract]), label);
    const known = measuring({from: () => ({select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data: p, error: null})})}, p, {calls});
    const measured = await load(known).planCapacityOfProject(known, p.id, plan, {source});
    assert.deepEqual([...new Set(calls.map(c => c.p_milestone))], one ? [0, null] : [0, 1, null], label);
    assert.deepEqual(measured, await load(known).planCapacity(known, p, saved, {source}), label);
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
const REPAIR = 'TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n';
const missing = (n, all) => `\n${n} of ${all} findings are not shown, because this start has no room for them. The complete list is saved with the repair.`;
// What a text takes in the evidence of a start, where it stands as JSON and is counted by the character.
const held = text => [...JSON.stringify(text)].length - 2;
/** What a text of findings adds about those that it does not show. */
const named = (findings, numbers) => missing(numbers.length, findings.length) + ' The ones not shown begin:\n' + numbers.map(n => { const line = [...`${n}. ${findings[n - 1].replace(/\s+/g, ' ')}`]; return line.slice(0, 100).join('') + (line.length > 100 ? '…' : ''); }).join('\n');
const repair = async (p, findings, state = {}) => {
  const db = measuring({}, p, state), compose = text => capacity.developmentStart(p, 'SOURCE', text), at = async text => { const start = compose(text); return capacity.measureStart(db, p, 'development', start.objective, start.evidence); };
  const widest = await at('x'.repeat(capacity.FINDINGS_ROOM)), text = capacity.packFindings(findings, widest), evidence = widest.checks.find(c => c.name === 'development.evidence');
  return {text, evidence, measured: await at(text), room: capacity.FINDINGS_ROOM - Math.max(0, evidence.chars - evidence.limit), at};
};
/** A project whose coding start leaves exactly this room for its findings; without a number the start has more room than any findings may take. */
const leaving = async (profile, room) => {
  const p = project({profile, spec: planOf(profile)});
  // A game is repeated in the evidence until that has no room for it, and cited from then on.
  if (room !== undefined) for (const _start of ['with its game', 'with a cited game']) { const {evidence} = await repair(p, ['x']); p.spec.milestones[0].instruction += 'z'.repeat(evidence.limit + capacity.FINDINGS_ROOM - room - evidence.chars); }
  assert.equal((await repair(p, ['x'])).room, room ?? 6000);
  return p;
};
test('findings that fit are all listed, whole and in their order', async () => {
  assert.equal(capacity.FINDINGS_ROOM, 6000);
  for (const profile of ['software', 'game']) {
    const {text, measured} = await repair(await leaving(profile), ['The reset “fails”.', 'Row 2\nis cut.', 'No focus ring.']);
    assert.equal(text, REPAIR + '1. The reset “fails”.\n2. Row 2\nis cut.\n3. No focus ring.');
    assert.equal(measured.fits, true);
  }
});
test('findings that do not fit are left out whole and counted, and the start still fits', async () => {
  for (const profile of ['software', 'game']) for (const given of [undefined, 6000, 5999, 4500, 2000]) {
    // Quotes and line breaks take two characters in the evidence. There is room for one long finding and the short ones, but not for two.
    const room = given ?? 6000, long = 'quote " and\nline '.repeat(Math.floor(room * 0.6 / 19)), findings = ['First.', long, 'Third.', long, long, 'Last.'];
    const {text, measured, at} = await repair(await leaving(profile, given), findings);
    assert.equal(text, REPAIR + `1. First.\n2. ${long}\n3. Third.\n6. Last.` + named(findings, [4, 5]));
    assert.match(text, /\n4\. quote " and line quote .{70,80}…\n5\. quote " and line /);
    assert.equal(measured.fits, true);
    const next = text + '\n4. ' + long;
    assert.ok(held(text) <= room && held(next) > room, 'the next finding has no room');
    assert.equal((await at(next)).fits, given === undefined, 'the request for the report needs the rest of an evidence that has more room');
  }
});
// The checks of a deployed page failed in twelve scenarios, each with a long text for every screen.
test('a repair names every check that failed, also those whose finding has no room', async () => {
  const findings = Array.from({length: 12}, (_, i) => `scenario-${i + 1}-stays-visible: ` + 'mobile: Step 2 expected the saved text.\n'.repeat(48));
  for (const profile of ['software', 'game']) {
    const {text, measured} = await repair(await leaving(profile), findings);
    assert.equal(measured.fits, true);
    assert.deepEqual(findings.map((_, i) => text.includes(`\n${i + 1}. scenario-${i + 1}-stays-visible: `)), Array(12).fill(true), text.slice(-1500));
    assert.deepEqual(findings.filter(finding => text.includes(finding)), findings.slice(0, 2));
    // The beginnings keep their room, even where one more finding would fit without them.
    const shorter = findings.map(finding => finding.slice(0, 1850)), some = (await repair(await leaving(profile), shorter)).text;
    assert.ok(held(REPAIR + shorter.slice(0, 3).join('\n') + missing(9, 12)) < 6000);
    assert.equal(some, REPAIR + shorter.slice(0, 2).map((finding, i) => `${i + 1}. ${finding}`).join('\n') + named(shorter, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    // Without room for all of them beside a whole finding, they are counted.
    const many = Array.from({length: 70}, (_, i) => `scenario-${i + 1}: ` + 'x'.repeat(500)), text70 = (await repair(await leaving(profile), many)).text;
    assert.equal(text70, REPAIR + many.slice(0, 11).map((finding, i) => `${i + 1}. ${finding}`).join('\n') + missing(59, 70));
  }
});
test('the room for findings is used to the last character', async () => {
  for (const profile of ['software', 'game']) for (const given of [undefined, 6000, 1500]) {
    const p = await leaving(profile, given), room = given ?? 6000, evidence = async findings => { const {text, measured} = await repair(p, findings); assert.equal(measured.fits, true); return [text, sizes(measured)['development.evidence']]; };
    // Quotes, a line break and a character of two units in JavaScript.
    const long = 'a "b" \u{1F3B2}\n'.repeat(40), padded = (text, by = 0) => long + 'x'.repeat(room - held(text) + by), full = REPAIR + '1. First.\n2. ' + long, large = ['First.', 'x'.repeat(40000), long], beside = REPAIR + '1. First.\n3. ' + long + named(large, [2]), closed = full + '\n3. x';
    for (const [findings, whole, not = []] of [[['First.', padded(full)], REPAIR + '1. First.\n2. ' + padded(full)], [['First.', padded(full, 1)], REPAIR + '1. First.', [2]],
      // The last finding is shorter than the sentence that counts what is missing, so only the complete list has room.
      [['First.', padded(closed), 'x'], REPAIR + '1. First.\n2. ' + padded(closed) + '\n3. x'], [['First.', padded(closed, 1), 'x'], REPAIR + '1. First.\n3. x', [2]],
      // The same holds for the findings that are shown beside one that never fits.
      [large.with(2, padded(beside)), REPAIR + '1. First.\n3. ' + padded(beside), [2]], [large.with(2, padded(beside, 1)), REPAIR + '1. First.', [2, 3]]]) {
      const [shown, chars] = await evidence(findings), text = whole + (not.length ? named(findings, not) : '');
      assert.equal(shown, text);
      if (given && held(text) === room) assert.equal(chars, 30000);
    }
    assert.deepEqual([held(REPAIR + '1. First.\n2. ' + padded(full)), held(REPAIR + '1. First.\n2. ' + padded(closed) + '\n3. x'), held(REPAIR + '1. First.\n3. ' + padded(beside) + named(large, [2]))], [room, room, room]);
  }
});
test('when not one finding fits, a repair shows the beginning of the shortest one, and starts', async () => {
  // The shortest is the one that takes the least room: quotes take two characters. A dice takes one, although JavaScript counts two.
  const cases = [[['x'.repeat(9000), 'The reset fails. ' + 'y'.repeat(8000), '"'.repeat(7000)], 2, 1], [['\u{1F3B2}'.repeat(8000)], 1, 1], [['a'.repeat(20000), '\n"'.repeat(3100)], 2, 2]];
  for (const profile of ['software', 'game']) for (const given of [undefined, 6000, 1000]) for (const [findings, number, width] of cases) {
    const {text, measured, room} = await repair(await leaving(profile, given), findings), finding = [...`${number}. ${findings[number - 1]}`];
    const cut = length => `${REPAIR}${finding.slice(0, length).join('')}…\nThis is the beginning of one of ${findings.length} findings, because this start has no room for more. The complete list is saved with the repair.`;
    const length = [...text].length - [...cut(0)].length;
    assert.equal(text, cut(length));
    assert.ok(held(text) <= room && held(cut(length + 1)) > room && held(text) > room - width, 'as much of it as there is room for');
    assert.equal(text.isWellFormed(), true, 'no character is cut in half');
    assert.equal(measured.fits, true);
  }
  // Characters of two units are counted as the database counts them, so this finding has room.
  const dice = '\u{1F3B2}'.repeat(5000);
  assert.equal((await repair(await leaving('software'), [dice])).text, REPAIR + '1. ' + dice);
});
test('a start that has no room even for that stops with its numbers', async () => {
  for (const profile of ['software', 'game']) {
    const {text, measured} = await repair(await leaving(profile, 100), ['First.', 'Second.']), over = held(text) - 100;
    assert.equal(text, REPAIR + '…\nThis is the beginning of one of 2 findings, because this start has no room for more. The complete list is saved with the repair.');
    assert.deepEqual(measured.checks.filter(c => c.chars > c.limit), [{name: 'development.evidence', chars: 30000 + over, limit: 30000, milestone: 1}]);
  }
});
test('the findings of a repair change neither the objective of its start nor the prepared input nor the marker', async () => {
  for (const p of every()) {
    const queued = {contract: packageContract(p.spec, command(p, {milestoneIndex: p.milestone_index})), instruction: 'Write the board.', paths: ['app/pilot/page.tsx']}, {measured, at} = await repair(p, ['x'.repeat(5000), 'Short.'], p.organization_version ? {package: queued} : {});
    const others = capacity => capacity.checks.filter(c => c.name !== 'development.evidence'), none = await at(null);
    assert.deepEqual(others(measured), others(none));
    assert.equal(others(none).length, p.organization_version ? 3 : 2);
    assert.ok(sizes(measured)['development.evidence'] > sizes(none)['development.evidence'] + 4500);
  }
});

// ---------------------------------------------------------------------------
// A request of the owner that leaves no room for anything else
// ---------------------------------------------------------------------------
const coverage = answer => { const asked = []; return {asked, rpc: async name => { asked.push(name); return name === 'project_usage_metered' ? answer : {data: false, error: null}; }}; };
const covered = {data: true, error: null}, uncovered = {data: false, error: null}, wordy = (over = {}) => project({organization_version: 1, objective: 'o'.repeat(8000), clarifications: 'c'.repeat(8000), ...over});

test('the longest request of a covered project leaves room for its plan, its package and the command of its Director', async () => {
  const ordinary = {...organization.strategy, direction: 'd'.repeat(2000)};
  for (const profile of ['software', 'game']) for (const [answer, fits] of [[covered, true], [uncovered, false]]) {
    const p = wordy({profile, spec: planOf(profile)}), db = measuring(coverage(answer), p), plan = await capacity.planCapacity(db, p, p.spec), {proposed, without} = await capacity.packageStartCapacity(db, p, command(p));
    assert.deepEqual([plan.fits, proposed.fits, without.fits, plan.checks.map(c => c.name)], [fits, fits, fits, NAMES], profile);
    if (!fits) assert.deepEqual(plan.checks.filter(c => c.chars > c.limit).map(c => c.name), ['development.objective', 'development.input', 'assessment.objective'], profile);
    for (const over of [{}, {phase: 'research', spec: null, approval_hash: null, approved_hash: null, baseline_sha: null}]) {
      // Of this request only a very short direction would leave room for the starts that repeat it.
      const at = {...p, objective: 'o'.repeat(7500), clarifications: '', ...over}, excess = await capacity.strategyExcess(measuring(coverage(answer), at), at, ordinary);
      assert.equal(excess === null, fits, `${profile} ${over.phase}`);
    }
  }
});
test('a start cites the words of the owner only where it has no room for them, and says where the coder reads them', async () => {
  const heading = 'ORIGINAL USER OUTCOME (must remain authoritative):', asks = async (p, source, answer = covered) => { const db = coverage(answer); return [await capacity.withRoom(db, p, source, async text => capacity.developmentStart(p, text, null).objective, text => text.length <= 12000), db.asked]; };
  for (const p of every()) {
    const long = {...p, objective: 'o'.repeat(8000), clarifications: 'c'.repeat(8000)}, trial = await capacity.projectSource(long, true), source = await capacity.projectSource(long), own = text => capacity.developmentStart(long, text, null).objective;
    assert.deepEqual(await asks(p, await capacity.projectSource(p)), [capacity.developmentStart(p, await capacity.projectSource(p), null).objective, []], 'a start with room asks nothing');
    if (p.organization_version === 0) { assert.deepEqual(await asks(long, source), [own(source), []]); continue; }
    const [cited, asked] = await asks(long, source);
    assert.ok(cited.startsWith(heading + ' ') && cited.endsWith(own('')) && !/ooo|ccc/.test(cited), cited.slice(0, 300));
    assert.match(cited.slice(0, cited.length - own('').length), /^[^\n]*complete text is saved with this project and opens the coding request\.$/);
    assert.deepEqual(asked, ['project_usage_metered']);
    assert.deepEqual(await asks(long, source, uncovered), [own(source), ['project_usage_metered']]);
    assert.deepEqual(await asks(long, trial), [own(trial), []], 'a provider trial');
    await assert.rejects(asks(long, source, {data: null, error: {message: 'connection timeout'}}), error => error.name === 'StartCapacityUnavailable' && /connection timeout/.test(error.message));
  }
});
test('a plan that is too long by itself is returned with what it has to lose, whatever the length of the request', async () => {
  const size = async words => { const p = wordy({objective: 'o'.repeat(words)}); p.spec.requirements = ['r'.repeat(11000)]; return capacity.planCapacity(measuring(coverage(covered), p), p, p.spec); };
  const [first, second] = [await size(8000), await size(100)], {chars, limit} = first.checks.find(c => c.name === 'assessment.objective');
  assert.deepEqual([first.fits, first], [false, second]);
  assert.ok(chars - limit > 0 && chars - limit < 2000, String(chars - limit));
  assert.deepEqual(first.checks.filter(c => c.chars > c.limit).map(c => c.name), ['assessment.objective']);
});
test('a mission whose start cites the words of the owner gets them back, and every other objective stays as it is', async () => {
  const p = wordy(), read = [], known = load({from: table => ({select: columns => ({eq: (...of) => ({maybeSingle: async () => { read.push([table, columns, ...of]); return {data: p, error: null}; }})})})});
  const objective = await known.withRoom(coverage(covered), p, 'long', async text => text + '\n\nTHE REST', text => !text.startsWith('long')), words = `ORIGINAL USER OUTCOME (must remain authoritative):\n${p.objective}\n${p.clarifications}`;
  assert.equal(await known.completeObjective({project_id: p.id, objective}), words + '\n\nTHE REST');
  assert.deepEqual(read, [['work_projects', '*', 'id', p.id]]);
  for (const other of [{project_id: p.id, objective: words + '\n\nTHE REST'}, {project_id: p.id, objective: 'Quoted. ' + objective}, {project_id: null, objective}, {objective}]) assert.equal(await known.completeObjective(other), other.objective);
  assert.equal(read.length, 1);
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
      approved ? [] : [[...specificationText(p, frozen.frozenSource(p, {...organization, strategy: long}, false), true)].length]);
    assert.match(capacity.strategyCapacityReason(excess), /^Start capacity exceeded: .*The plan command causes this: every later start repeats its purpose, direction, outcomes, milestones and organizations/);
    // An outcome that leaves no room by itself is not the fault of the command.
    const crowded = {...p, objective: 'o'.repeat(12000)};
    assert.equal(await capacity.strategyExcess(measuring(answers, crowded), crowded, long), null);
  }
  // Milestones that are finished start no more. After the last one the final assessment and a repair of the last milestone still repeat the command.
  for (const [milestone_index, starting] of [[0, [0, 1]], [1, [1]], [2, [1]]]) {
    const p = project({organization_version: 1, milestone_index}), calls = [];
    assert.equal((await capacity.strategyExcess(measuring(answers, p, {calls}), p, long)).fits, false);
    const once = [...starting.map(index => ['development', index]), ['assessment', null]];
    assert.deepEqual(calls.map(c => [c.p_kind, c.p_milestone]), [...once, ...once], 'with the command and without it');
  }
  // The command itself uses the room that a reviewed plan was given to grow, approved or not. Before a plan is written that room is kept.
  const outline = {path: '/', scenarios: []}, smallest = {name: '', summary: '', requirements: [], allowedPaths: [], milestones: [{title: '', instruction: '', contract: outline}], finalContract: outline};
  for (const [over, growth] of [[{}, 0], [{approved_hash: null}, 0], [{phase: 'research', spec: null, approval_hash: null, approved_hash: null, baseline_sha: null}, 1000]]) {
    const at = project({organization_version: 1, ...over}), known = measuring(answers, at);
    const {checks} = await capacity.planCapacity(known, at, at.spec ?? smallest, {projectText: growth}), room = Math.min(...checks.filter(c => /objective|input/.test(c.name)).map(c => c.limit - c.chars));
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
  const cuts = [...readFileSync('lib/missions/worker.ts', 'utf8').matchAll(/^\s*const (?:detail|stopDetail)=.*storable\(.*,(\d+)\)/gm)].map(found => Number(found[1])), mission = Math.min(...cuts);
  assert.equal(cuts.length, 2);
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
test('the statement for a writer names the limits that are enforced', async () => {
  const {SPECIFICATION_LIMIT} = modules()('@/lib/projects/contract'), number = n => n.toLocaleString('en-US'), p = project();
  const limits = Object.fromEntries((await capacity.planCapacity(measuring({}, p), p, p.spec)).checks.map(c => [c.name, number(c.limit)]));
  const game = capacity.startCapacityStatement('game'), software = capacity.startCapacityStatement('software'), receipts = `travel together in ${limits['assessment.evidence']} characters`;
  for (const [text, parts] of [[game, [receipts]], [software, [`The complete plan takes at most ${number(SPECIFICATION_LIMIT)} characters, where a milestone contract that equals finalContract counts once.`, receipts, `the original user outcome, the direction of the project and all requirements in ${limits['assessment.objective']}.`]]])
    for (const part of parts) assert.ok(text.includes(part), part);
  assert.deepEqual([game, software].map(text => text.match(/\d+,\d+/g)), [['24,000'], ['20,000', '24,000', '12,000']], 'and no other one: a coding start only cites the plan');
  assert.doesNotMatch(game + software, /bytes/);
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
  // A module that imports nothing itself (the helper that cuts texts) brings nothing with it.
  const alone = file => !/^import (?!type )/m.test(readFileSync(file, 'utf8'));
  assert.deepEqual([...seen].filter(file => file.startsWith('lib/missions/') && !alone(file) || /^lib\/projects\/(worker|organization)\.ts$/.test(file)), []);
});
