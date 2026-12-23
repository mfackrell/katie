import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {measuredStart} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// Every phase start is measured once, as it is stored, before it starts. A start or a plan that does not fit is a
// named stop with its numbers, and a size that is not known is a wait. The real project worker runs against a
// recording store; synthetic identifiers only.
const HASH = 'b'.repeat(64), BASE = 'a'.repeat(40), HEAD = 'd'.repeat(40), BUILD = 'e'.repeat(40);
const contract = name => ({path: '/pilot', scenarios: [{name, steps: [{action: 'click', selector: '#move'}, {action: 'expectText', selector: '#state', value: 'Moved'}]}]});
const softwarePlan = () => ({name: 'Token board', summary: 'A usable board', requirements: ['Move the token and reset the board.'], allowedPaths: ['app/pilot/'],
  milestones: [{title: 'Board', instruction: 'Build the board and moves', contract: contract('Move')}, {title: 'Reset', instruction: 'Add the reset', contract: contract('Reset')}], finalContract: contract('Reset')});
const gamePlan = () => { const g = gameFixture(); return {...softwarePlan(), allowedPaths: g.allowedPaths, finalContract: g.contract, game: g.game,
  milestones: [{title: 'Rules', instruction: 'Build the rules', contract: g.contract}, {title: 'Final', instruction: 'Finish the game', contract: g.contract}]}; };
const project = (over = {}) => ({id: randomUUID(), actor_id: randomUUID(), chat_id: randomUUID(), objective: 'Create a browser token board with a reset.', clarifications: '', profile: 'software',
  repository_id: null, status: 'running', phase: 'development', spec: softwarePlan(), approval_hash: HASH, approved_hash: HASH, baseline_sha: BASE, verified_sha: null, preview: null, milestone_index: 0,
  cycles: 0, max_cycles: 8, max_missions: 12, token_allowance: 600000, deadline: new Date(Date.now() + 3600000).toISOString(), active_mission_id: null, lease: randomUUID(), detail: null, result: null, organization_version: 0, ...over});
const run = (kind, over = {}) => ({mission_id: randomUUID(), kind, ordinal: 1, milestone_index: 0, binding: null, outcome: null, created_at: new Date().toISOString(), ...over});

// The modules are loaded once. They read the scenario that runs.
let world;
const none = async () => null;
const rows = table => {
  const {p, events} = world;
  if (table === 'work_projects') return {data: structuredClone(p), error: null};
  if (table === 'project_events') return events instanceof Error ? {data: null, error: {message: events.message}} : {data: structuredClone(events), error: null};
  return {data: [], error: null};
};
const query = table => {
  const filters = [], one = async () => { const a = rows(table); return {...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data}; };
  world.reads.push({table, filters});
  const q = new Proxy({}, {get: (_target, key) => key === 'then' ? (ok, no) => { const a = rows(table); return Promise.resolve({...a, data: a.data === null || Array.isArray(a.data) ? a.data : [a.data]}).then(ok, no); }
    : key === 'maybeSingle' || key === 'single' ? one : (...args) => { filters.push([key, ...args]); return q; }});
  return q;
};
const rpc = async (name, args) => {
  const {p, calls, answers, measure, state} = world;
  calls.push({name, args: structuredClone(args)});
  if (name === 'project_start_measure') return (measure ?? (sized => sized))(measuredStart(p, args, state), args);
  if (name === 'claim_work_project') return p.status === 'running' ? structuredClone(p) : null;
  if (name in answers) return typeof answers[name] === 'function' ? answers[name](args) : structuredClone(answers[name]);
  return {project_provider_mode: false, project_dispatch_recovery_candidates: [], project_standing_resume_due: {resumed: []}, finish_work_project: true}[name] ?? null;
};
const db = {from: query, rpc: async (name, args) => { try { return {data: await rpc(name, args), error: null}; } catch (error) { return {data: null, error: {message: error.message}}; } }};
const receipts = modules()('@/lib/projects/game-evidence'), {digest, singleIncrement} = modules()('@/lib/projects/contract'), {startCapacityStatement} = modules()('@/lib/projects/start-capacity');
const load = modules({
  '@/lib/projects/game-evidence': {...receipts, projectAssessmentEvidence: (...args) => { if (world.receipts) throw world.receipts; return receipts.projectAssessmentEvidence(...args); }},
  '@/lib/projects/store': {projectRpc: rpc, projectRuns: async () => structuredClone(world.runs), milestoneEvidence: async () => structuredClone(world.evidence), acceptanceBinding: binding => binding, getDevelopmentProjectContext: none},
  '@/lib/data/supabase/admin': {getSupabaseAdminClient: () => db},
  '@/lib/missions/store': {readMission: async id => { assert.ok(world.missions[id], 'an unknown mission was read'); return structuredClone(world.missions[id]); }},
  '@/lib/agents/store': {readTask: async id => ({id})},
  '@/lib/agents/development': {dispatchOwnerRenewedNativeDevelopment: async () => false, recoverUnusedNativeStartup: async () => false, developmentPreview: none, maintainDeliveryAuthorizations: async () => {},
    reconcileDevelopment: none, retryImmutableProjectVerification: async () => false, loadRetainedReviewSettlement: none, retainedDevelopmentEvidence: none, projectAcceptanceSchema: {safeParse: () => ({success: false})}},
  '@/lib/projects/organization': {organizationProjectEvidence: async () => { world.composed++; if (world.strategy instanceof Error) throw world.strategy; return world.strategy; }},
  '@/lib/projects/preview': {advanceDeployedPreview: none, verifyDeployedPreview: none, PreviewAccessUnavailable: class extends Error {}},
  '@/lib/projects/deployed-acceptance': {databaseAcceptanceStore: () => ({})},
  '@/lib/projects/visual-acceptance': {projectVisualAcceptance: async () => ({passed: true, detail: 'Reviewed', visualAcceptance: null, ...world.visual}), boundAssessmentVisualReview: () => null},
  '@/lib/projects/release': {runProjectRelease: async () => {}},
  '@/lib/projects/specialist-dispatch': {runSpecialistResourceBatch: async () => {}},
  '@/lib/projects/recovery-budget': {announceBlockedRecoveryResources: async () => false},
  '@/lib/projects/specification-route-recovery': {recoverSpecificationRoute: async () => false},
  '@/lib/projects/specification-recovery': {loadSpecificationRecovery: none, specificationProjectAdmission: () => ({missionTokens: 1, futureTokens: 1, requiredTokens: 2, requiredMissionSlots: 1}), specificationRecoveryKey: () => 'key'},
  '@/lib/projects/followup': {loadProjectFollowupSource: async () => world.predecessor, projectFollowupBaseline: () => BASE, projectFollowupPlanningEvidence: forms => [forms].flat()},
  '@/lib/projects/management-context-preflight': {preflightManagementContext: none},
  '@/scripts/benchmark/full-project-gate.mjs': {loadFullBenchmarkBinding: async () => world.binding ?? null},
  '@octokit/rest': {Octokit: class { constructor() { throw Error('The repository was read'); }}},
}), {runProjectBatch} = load('@/lib/projects/worker'), {planCapacityOfProject} = load('@/lib/projects/start-capacity');

/**
 * One project in front of the real worker. `measure` changes the answer of the measurement, `state` its limits and
 * packages, `events` are the events of the project, newest first, and `evidence` is its milestone evidence.
 */
function coordinator(p, given = {}) {
  const scenario = {p, missions: {}, runs: [], events: [], evidence: [], answers: {}, state: {}, strategy: {strategy: {purpose: 'Deliver it'}, acceptedComponents: []}, predecessor: null, composed: 0, calls: [], reads: [], logs: [], ...given};
  const named = name => scenario.calls.filter(c => c.name === name).map(c => c.args);
  return Object.assign(scenario, {named, finishes: () => named('finish_work_project'), measured: () => named('project_start_measure'), async tick() {
    world = scenario;
    const saved = {}, sha = process.env.VERCEL_GIT_COMMIT_SHA;
    for (const level of ['error', 'warn', 'info']) { saved[level] = console[level]; console[level] = (...args) => scenario.logs.push([level, ...args]); }
    process.env.VERCEL_GIT_COMMIT_SHA = 'build' in scenario ? scenario.build : BUILD;
    try { return await runProjectBatch(); } finally { Object.assign(console, saved); if (sha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA; else process.env.VERCEL_GIT_COMMIT_SHA = sha; }
  }});
}
const RESEARCH = {phase: 'research', missionStatus: 'completed', evidence: {reviewedMissionId: randomUUID()}, result: 'Reviewed research.'};
const unapproved = {spec: null, approval_hash: null, approved_hash: null, baseline_sha: null};
const starts = {
  research: () => [project({phase: 'research', ...unapproved}), {}],
  specification: () => [project({phase: 'specification', ...unapproved}), {evidence: [RESEARCH]}],
  development: () => [project(), {}],
  assessment: () => {
    const p = project({phase: 'assessment', milestone_index: 2, verified_sha: HEAD, preview: {url: 'https://pilot.example/pilot', headSha: HEAD, browserAcceptance: {passed: true, checks: []}}});
    const final = run('development', {milestone_index: 1, outcome: {head: HEAD, verification: {testedHeadSha: HEAD}}});
    return [p, {runs: [final], evidence: [{phase: 'development', index: 1, missionStatus: 'completed', evidence: final.outcome}]}];
  },
};
const processed = {claimed: 1, status: 'processed'};

test('every phase start is measured once, and what starts is what was measured', async () => {
  for (const [phase, make] of Object.entries(starts)) for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) {
    const [p, given] = make(), f = coordinator(Object.assign(p, {profile, organization_version, ...(p.spec && profile === 'game' ? {spec: gamePlan()} : {})}), given), label = `${phase} ${profile} ${organization_version}`;
    assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, ['child']], label + JSON.stringify(f.finishes().at(-1)?.p_data).slice(0, 300));
    const {kind, objective, evidence} = f.finishes()[0].p_data;
    assert.equal(kind, phase);
    assert.deepEqual(f.measured(), [{p_project: p.id, p_kind: phase, p_objective: objective, p_evidence: evidence, p_command: null, p_milestone: null}], label);
    assert.ok(f.calls.findIndex(c => c.name === 'project_start_measure') < f.calls.findIndex(c => c.name === 'finish_work_project'), label);
  }
});

test('an assessment that starts before its visual review says so, and is measured with it', async () => {
  for (const pendingAssessmentReview of [true, false]) {
    const [p, given] = starts.assessment(), f = coordinator(Object.assign(p, {organization_version: 1}), {...given, answers: {project_provider_mode: true}, visual: {passed: !pendingAssessmentReview, pendingAssessmentReview}});
    assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, ['child']], JSON.stringify(f.finishes().at(-1)?.p_data).slice(0, 300));
    const {evidence} = f.finishes()[0].p_data;
    assert.equal(evidence.visualReviewPending, pendingAssessmentReview || undefined);
    assert.deepEqual(f.measured().at(-1).p_evidence, evidence);
  }
});
test('a follow-up project starts with the wording for its predecessor', async () => {
  for (const [phase, wording] of [['research', 'are supplied in projectEvidence.priorProject.'], ['specification', 'projectEvidence.priorProject retains exact source']]) for (const predecessor of [null, {id: 'predecessor'}]) {
    const [p, given] = starts[phase](), f = coordinator(p, {...given, predecessor});
    await f.tick();
    const {objective, evidence} = f.finishes()[0].p_data;
    assert.deepEqual([objective.includes(wording), evidence.priorProject ?? null], [predecessor !== null, predecessor], phase);
  }
});
test('a follow-up project takes the longest form of its predecessor that its start has room for', async () => {
  const long = {id: 'long', text: 'x'.repeat(30000)}, middle = {id: 'middle', text: 'x'.repeat(20000)}, short = {id: 'short'};
  for (const phase of ['research', 'specification']) for (const [predecessor, research, taken] of [[[middle, short], 'Reviewed.', middle], [[long, middle, short], 'Reviewed.', middle], [[long, middle, short], 'r'.repeat(12000), phase === 'research' ? middle : short]]) {
    const [p, given] = starts[phase](), f = coordinator(p, {...given, predecessor, evidence: [{...RESEARCH, result: research}]});
    assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, ['child']]);
    const {objective, evidence} = f.finishes()[0].p_data;
    assert.deepEqual(evidence.priorProject, taken, phase);
    assert.deepEqual([f.measured().at(-1).p_objective, f.measured().at(-1).p_evidence], [objective, evidence], 'what starts is what was measured');
  }
  const [p, given] = starts.research(), f = coordinator(p, {...given, predecessor: [long, {...long, id: 'last'}]});
  await f.tick();
  assert.match(block(f).detail, /^Start capacity exceeded: research\.evidence 30,\d{3} of 30,000 characters/);
});
// A project of the full benchmark in an approved continuation. Its starts name the continuation.
const CONTINUATION = {id: randomUUID(), plan_hash: 'f'.repeat(64), deadline: new Date(Date.now() + 3600000).toISOString(), plan: {specificationTokens: 1, developmentTokens: 1, assessmentTokens: 1, additionalTokenCap: 3}};
const continued = given => ({...given, binding: {trial_id: 'trial'}, answers: {...given.answers, benchmark_active_full_continuation: CONTINUATION}});
const continuationOf = evidence => [evidence.benchmarkContinuationId, evidence.benchmarkContinuationPlanHash];
async function onBenchmarkServer(environment, run) {
  const before = process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT, set = value => { if (value === undefined) delete process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT; else process.env.KATIE_FULL_BENCHMARK_ENVIRONMENT = value; };
  set(environment);
  try { return await run(); } finally { set(before); }
}
test('a start in a benchmark continuation names it, and is measured with it', async () => {
  for (const environment of ['production', undefined]) for (const [phase, make] of Object.entries(starts)) {
    const [p, given] = make(), f = coordinator(Object.assign(p, {profile: 'game', ...(p.spec ? {spec: gamePlan()} : {})}), continued(given));
    assert.deepEqual([await onBenchmarkServer(environment, () => f.tick()), f.finishes().map(a => a.p_action)], [processed, ['child']], phase + JSON.stringify(f.finishes().at(-1)?.p_data).slice(0, 300));
    const {evidence} = f.finishes()[0].p_data;
    assert.deepEqual(continuationOf(evidence), environment ? [CONTINUATION.id, CONTINUATION.plan_hash] : [undefined, undefined], phase);
    assert.deepEqual(f.measured().at(-1).p_evidence, evidence, phase);
  }
});

const block = f => { assert.deepEqual(f.finishes().map(a => a.p_action), ['block']); return f.finishes()[0].p_data; };
test('a start that does not fit is a named stop with its numbers and starts nothing', async () => {
  for (const [phase, make] of Object.entries(starts)) for (const [field, change] of [
    ['objective', sized => ({...sized, objective: {...sized.objective, limit: sized.objective.chars - 321}, fits: false})],
    ['evidence', sized => ({...sized, evidence: {...sized.evidence, chars: 30321}, fits: false})]]) {
    const [p, given] = make(), f = coordinator(p, {...given, measure: change});
    assert.deepEqual(await f.tick(), processed);
    const {detail, capacity, impediment} = block(f), check = capacity.checks.find(c => c.name === `${phase}.${field}`);
    assert.match(detail, new RegExp(`^Start capacity exceeded: ${phase}\\.${field} [\\d,]+ of [\\d,]+ characters \\(321 over${phase === 'development' ? ', milestone 1' : ''}\\)\\.$`));
    assert.deepEqual([capacity.version, capacity.fits, check.chars - check.limit], [1, false, 321]);
    assert.deepEqual([impediment.kind, impediment.step, impediment.impediment], ['blocked', phase, detail]);
    assert.match(impediment.minimumAction, /No requirement is removed to make it fit/);
  }
});

// ---------------------------------------------------------------------------
// The writer of a plan
// ---------------------------------------------------------------------------
const STATEMENT = '\n\nSIZE OF THE PLAN: ';
test('a covered project starts its coding and its assessment however long the words of its owner are', async () => {
  const words = {objective: 'o'.repeat(8000), clarifications: 'c'.repeat(8000)}, heading = 'ORIGINAL USER OUTCOME (must remain authoritative):';
  for (const phase of ['development', 'assessment']) for (const profile of ['software', 'game']) for (const [organization_version, project_usage_metered, project_provider_mode, started] of [[1, true, false, true], [1, false, false, false], [1, true, true, false], [0, true, false, false]]) {
    const [p, given] = starts[phase](), f = coordinator(Object.assign(p, words, {profile, organization_version, ...(profile === 'game' ? {spec: gamePlan()} : {})}), {...given, answers: {project_usage_metered, project_provider_mode}});
    const label = `${phase} ${profile} ${organization_version} ${project_usage_metered} ${project_provider_mode}`, [short] = starts[phase](), plain = coordinator(Object.assign(short, {profile, organization_version, spec: p.spec, preview: p.preview}), {...given, answers: {project_provider_mode}, strategy: null});
    assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, [started ? 'child' : 'block']], label);
    if (!started) { assert.match(block(f).detail, new RegExp(`^Start capacity exceeded: ${phase}\\.objective \\d\\d,\\d{3} of 12,000 characters`), label); continue; }
    const {objective, evidence} = f.finishes()[0].p_data, last = f.measured().at(-1);
    assert.deepEqual([last.p_objective, last.p_evidence], [objective, evidence], 'what starts is what was measured');
    assert.ok(objective.startsWith(heading + ' ') && !/ooo|ccc/.test(objective), objective.slice(0, 200));
    // Everything after the words of the owner is what every other start says.
    await plain.tick();
    const text = plain.finishes()[0].p_data.objective, own = text.slice(text.indexOf(phase === 'development' ? '\n\nAPPROVED DEVELOPMENT MILESTONE' : '\n\nFINAL WHOLE-PROJECT DELIVERY'));
    assert.ok(own.length > 500 && objective.endsWith(own), label);
    assert.deepEqual(evidence, plain.finishes()[0].p_data.evidence, label);
  }
});
test('the writer of a plan reads its size limits, and the start keeps its room for them', async () => {
  for (const profile of ['software', 'game']) {
    const [p, given] = starts.specification();
    p.profile = profile;
    const f = coordinator(p, given);
    await f.tick();
    const {objective} = f.finishes()[0].p_data, plain = objective.slice(0, objective.indexOf(STATEMENT));
    assert.equal(objective, plain + startCapacityStatement(profile));
    assert.equal(objective.split(STATEMENT).length, 2);
    assert.equal(f.measured().length, 1);
    // One character less than the start with the statement needs: the start keeps its own text and loses the statement.
    const short = coordinator(p, {...given, state: {agentLimit: [...objective].length - 1}});
    assert.deepEqual(await short.tick(), processed);
    assert.deepEqual(short.finishes().map(a => [a.p_action, a.p_data.objective]), [['child', plain]]);
    assert.deepEqual(short.measured().map(a => a.p_objective), [objective, plain]);
    // One character less than the start needs without the statement: it stops, and the numbers are those of the start itself.
    const none = coordinator(p, {...given, state: {agentLimit: [...plain].length - 1}});
    await none.tick();
    assert.match(block(none).detail, /^Start capacity exceeded: specification\.objective [\d,]+ of [\d,]+ characters \(1 over\)\.$/);
  }
  for (const phase of ['research', 'development', 'assessment']) { const f = coordinator(...starts[phase]()); await f.tick(); assert.ok(!f.finishes()[0].p_data.objective.includes(STATEMENT), phase); }
});

// ---------------------------------------------------------------------------
// The admission of a plan
// ---------------------------------------------------------------------------
const NAMES = ['development.objective', 'development.evidence', 'development.input', 'development.marker', 'assessment.objective', 'assessment.evidence'];
const reviewed = (over = {}, plan) => {
  const p = project({phase: 'specification', ...unapproved, active_mission_id: randomUUID(), ...over}), spec = plan ?? (p.profile === 'game' ? gamePlan() : softwarePlan());
  return [p, {missions: {[p.active_mission_id]: {mission: {id: p.active_mission_id, status: 'completed', project_kind: 'specification', project_id: p.id, result: JSON.stringify(spec)}, jobs: []}}}, spec];
};
const admissions = {
  'a reviewed plan': over => reviewed(over),
  'a reviewed plan of a provider trial': over => { const [p, given, spec] = reviewed({...over, organization_version: 1}); return [p, {...given, answers: {project_provider_mode: true}}, spec]; },
  'a plan that waits for its repository': over => { const spec = over?.profile === 'game' ? gamePlan() : softwarePlan(), p = project({phase: 'approval', spec, approval_hash: null, approved_hash: null, baseline_sha: null, ...over}); return [p, {}, spec]; },
};
test('a plan is saved for approval only with the measurement that admits it', async () => {
  for (const [name, make] of Object.entries(admissions)) for (const profile of ['software', 'game']) for (const organization_version of name.includes('provider') ? [1] : [0, 1]) {
    const [p, given, spec] = make({profile, organization_version}), f = coordinator(p, given);
    assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, ['spec']], `${name} ${profile} ${JSON.stringify(f.finishes().at(-1)?.p_data).slice(0, 300)}`);
    const {capacity, spec: saved} = f.finishes()[0].p_data;
    // One package carries the whole contract of a project with a management organization, so its plan is saved as one increment. A trial and a plan that was saved before keep their form.
    const joined = name === 'a reviewed plan' && organization_version === 1;
    assert.deepEqual([JSON.stringify(saved), capacity.version, capacity.fits, capacity.checks.map(c => c.name)], [JSON.stringify(joined ? singleIncrement(spec) : spec), 1, true, NAMES], name);
    // Every milestone of the saved plan and the final assessment were measured as future starts, and nothing was started.
    assert.deepEqual(f.measured().map(a => [a.p_kind, a.p_milestone]).sort(), [['assessment', null], ['development', 0], ...(joined ? [] : [['development', 1]])]);
    assert.equal(saved.milestones.length, joined ? 1 : 2);
    assert.ok(f.measured().every(a => a.p_command === null));
    assert.equal(f.composed, organization_version, 'the text of the project is composed once in a pass');
  }
});
test('a plan that does not fit is not saved: it stops by name before anything else is decided', async () => {
  for (const [name, make] of Object.entries(admissions)) for (const [profile, grow, check] of [
    ['software', plan => { plan.requirements = Array(30).fill('r'.repeat(400)); }, /^Start capacity exceeded: assessment\.objective [\d,]+ of 12,000 characters \([\d,]+ over, milestone 2\)\.$/],
    // A coding run reads its contract in bytes. This text has fewer characters than a plan may have.
    ['software', plan => { plan.milestones[0].contract.scenarios[0].steps.push(...Array.from({length: 6}, () => ({action: 'expectText', selector: '#state', value: '字'.repeat(1800)}))); }, /^Start capacity exceeded: development\.marker [\d,]+ of 32,000 bytes \([\d,]+ over, milestone 1\)\.$/],
    ['game', plan => { plan.requirements = Array(30).fill('r'.repeat(400)); }, /^Start capacity exceeded: assessment\.objective [\d,]+ of 12,000 characters \([\d,]+ over, milestone 2\)\.$/]]) {
    // With a repository the baseline would be read from GitHub.
    const [p, given, spec] = make({profile, repository_id: randomUUID()});
    grow(spec);
    if (p.spec) p.spec = spec; else given.missions[p.active_mission_id].mission.result = JSON.stringify(spec);
    const f = coordinator(p, given);
    assert.deepEqual(await f.tick(), processed);
    const {detail, capacity, impediment} = block(f);
    assert.match(detail, check, name);
    assert.deepEqual([capacity.fits, capacity.checks.map(c => c.name)], [false, NAMES]);
    assert.equal(impediment.impediment, detail);
    assert.deepEqual(f.reads.filter(r => ['repo_sync_runs', 'model_registry'].includes(r.table) || r.filters.some(([key]) => key === 'update')), [], name);
  }
});

// The strategy of a project and its accepted components can grow after its plan was written. A draft keeps 1,000 characters
// free for that, so the plan that was drafted up to its limit is not refused when they are used.
test('a plan that was drafted up to its limit stays admitted while the text of its project uses the room the draft kept', async () => {
  const text = length => ({strategy: {purpose: 'p'.repeat(length)}, acceptedComponents: []});
  for (const profile of ['software', 'game']) for (const [name, make] of Object.entries({...admissions, 'a stopped plan': over => reviewed(over), 'a stopped plan that waits for its repository': admissions['a plan that waits for its repository']})) {
    const [p, given, spec] = make({profile, organization_version: 1}), at = length => coordinator(p, {...given, strategy: text(length)});
    const draft = async length => { world = at(length); return planCapacityOfProject(db, p.id, spec); };
    const checks = capacity => capacity.checks.filter(c => /objective|input/.test(c.name)), over = capacity => capacity.checks.filter(c => c.chars > c.limit).map(c => c.chars - c.limit);
    const room = Math.min(...checks(await draft(0)).map(c => c.limit - c.chars));
    assert.deepEqual([over(await draft(room)), over(await draft(room + 1))], [[], [1]], 'the draft uses its room to the last character');
    for (const [longer, excess] of [[0, null], [1000, null], [1001, 1]]) {
      const capacity = name.startsWith('a stopped plan') ? (await attested({...p}, {...given, strategy: text(room + longer)})).sent[0].p_evidence.server
        : await (async () => { const f = at(room + longer); assert.deepEqual(await f.tick(), processed); assert.deepEqual(f.finishes().map(a => a.p_action), [excess ? 'block' : 'spec'], `${name} ${profile} ${longer}`); return f.finishes()[0].p_data.capacity; })();
      assert.deepEqual([capacity.fits, over(capacity)], excess ? [false, [excess]] : [true, []], `${name} ${profile} ${longer}`);
      // The numbers that are saved are those of the text as it is.
      const grown = checks(await draft(room + longer));
      assert.deepEqual(checks(capacity).map((check, index) => grown[index].chars - check.chars), [1000, 1000, 1000], name);
    }
  }
});

// ---------------------------------------------------------------------------
// A size that is not known
// ---------------------------------------------------------------------------
const outages = {
  'an error with a long text': () => { throw Error('m'.repeat(5000)); },
  'the function is missing': () => { throw Error('{"code":"PGRST202","message":"Could not find the function public.project_start_measure(p_command, p_evidence) in the schema cache"}'); },
  'nothing is returned': () => null,
  'the sizes are incomplete': sized => ({...sized, evidence: {}}),
};
test('a start or a plan that cannot be measured waits, and never stops, starts or counts as an error of the project', async () => {
  for (const [outage, measure] of Object.entries(outages)) for (const [name, make] of Object.entries({...starts, ...admissions})) {
    const [p, given] = make(), f = coordinator(p, {...given, measure});
    // Two passes in a row: a second identical error would end the project.
    for (const pass of [1, 2]) assert.deepEqual(await f.tick(), {claimed: 1, status: 'waiting_for_measurement'}, `${name}: ${outage}, pass ${pass}`);
    assert.deepEqual(f.finishes().map(a => a.p_action), ['wait', 'wait'], name);
    for (const {p_data, p_id, p_lease} of f.finishes()) {
      assert.deepEqual([p_id, p_lease, Object.keys(p_data)], [p.id, p.lease, ['detail']]);
      assert.match(p_data.detail, /^Start capacity could not be measured: .+\. The project waits, and the start is measured again before it starts\.$/);
      assert.doesNotMatch(p_data.detail, /Start capacity exceeded|PGRST/);
    }
    // The measurement is back: the same project goes on.
    delete f.measure;
    assert.deepEqual([await f.tick(), f.finishes().at(-1).p_action], [processed, name in starts ? 'child' : 'spec'], name);
  }
});
test('any other failure of a pass stays the coordination error it was', async () => {
  const [incomplete, given] = starts.assessment();
  Object.assign(incomplete, {profile: 'game', spec: {...gamePlan(), game: {...gamePlan().game, rules: null}}});
  for (const [f, reason] of [[coordinator(project({approved_hash: null})), 'Project scope not approved'], [coordinator(incomplete, given), 'Saved game contract is missing its approved rules']]) {
    assert.deepEqual(await f.tick(), {claimed: 1, status: 'error_recorded'});
    assert.deepEqual(f.finishes().map(a => [a.p_action, a.p_data.detail]), [['error', 'Project coordination error: Error; ' + reason]]);
  }
});

// ---------------------------------------------------------------------------
// The findings of a repair
// ---------------------------------------------------------------------------
const LIST = 'TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n';
const retry = (data = {}) => ({event: 'retry', data: {scopeHash: HASH, milestoneIndex: 0, detail: 'Fix these reviewer findings: Reset fails.', findings: ['Reset fails.', 'Row 2 is cut.'], ...data}});
const findingsOf = ({evidence}) => evidence.approvedMilestone.unresolvedFindings;
const repairing = (over = {}) => { const p = project({...over, ...(over.profile === 'game' ? {spec: gamePlan()} : {})}); return [p, {runs: [run('development')], events: [retry()]}]; };
test('a repair starts with the findings of its own event, also after a stop and a resume', async () => {
  for (const profile of ['software', 'game'])
    // The detail right after the review, the text of a stop, and the note of a resume.
    for (const detail of ['TARGETED REPAIR ONLY. Fix these reviewer findings: Reset fails.\nRow 2 is cut.', 'Start capacity exceeded: development.evidence 31,234 of 30,000 characters (1,234 over, milestone 1).', 'The stop was lifted.', null]) {
      const [p, given] = repairing({profile, detail}), f = coordinator(p, given);
      assert.deepEqual(await f.tick(), processed);
      const start = f.finishes()[0].p_data, size = f.measured();
      assert.equal(findingsOf(start), LIST + '1. Reset fails.\n2. Row 2 is cut.');
      assert.doesNotMatch(start.objective, /Reset fails|TARGETED REPAIR/, 'the evidence holds them once');
      assert.doesNotMatch(start.objective + JSON.stringify(start.evidence), /Start capacity exceeded|The stop was lifted/);
      // The room is measured with the longest text that findings may take, and then the start itself.
      assert.equal(size.length, 2);
      assert.equal(findingsOf({evidence: size[0].p_evidence}), 'x'.repeat(6000));
      assert.deepEqual([size[1].p_objective, size[1].p_evidence], [start.objective, start.evidence]);
      const read = f.reads.find(r => r.table === 'project_events');
      assert.deepEqual(read.filters, [['select', 'event,data'], ['eq', 'project_id', p.id], ['in', 'event', ['retry', 'child']], ['order', 'created_at', {ascending: false}], ['limit', 1]]);
    }
});
test('only a pending repair of this scope and milestone gives a start its findings', async () => {
  const cases = {
    'another scope': {events: [retry({scopeHash: 'c'.repeat(64)})]}, 'another milestone': {events: [retry({milestoneIndex: 1})]}, 'no scope': {events: [retry({scopeHash: undefined})]},
    'a repair that has started': {events: [{event: 'child', data: {}}, retry()]}, 'no event': {events: []}, 'no text': {events: [retry({findings: [' ', ''], detail: ''})]},
    'no attempt at this milestone': {runs: [run('research'), run('specification'), run('development', {milestone_index: 1})]},
  };
  for (const [name, change] of Object.entries(cases)) for (const profile of ['software', 'game']) {
    const [p, given] = repairing({profile, detail: 'The text of a stop.'}), f = coordinator(p, {...given, ...change});
    assert.deepEqual(await f.tick(), processed);
    assert.equal(findingsOf(f.finishes()[0].p_data), null, name);
    assert.equal(f.measured().length, 1, name);
    assert.equal(f.reads.some(r => r.table === 'project_events'), name !== 'no attempt at this milestone', name);
  }
});
test('findings of every stored form are listed', async () => {
  for (const [stored, listed] of [
    [{findings: [{id: 'R2', evidence: 'Reset fails.'}, 7]}, '1. {"id":"R2","evidence":"Reset fails."}\n2. 7'],
    [{findings: 'One text.'}, '1. One text.'],
    [{findings: undefined, detail: 'Actual deployed browser acceptance failed.'}, '1. Actual deployed browser acceptance failed.']]) {
    const [p, given] = repairing(), f = coordinator(p, {...given, events: [retry(stored)]});
    await f.tick();
    assert.equal(findingsOf(f.finishes()[0].p_data), LIST + listed, JSON.stringify(stored));
  }
});
test('findings that do not fit are counted in the start, and a repair without any room for them stops by name', async () => {
  const long = 'Long finding. '.repeat(400), events = [retry({findings: ['Reset fails.', long, 'Row 2 is cut.', long]})];
  for (const profile of ['software', 'game']) {
    const [p, given] = repairing({profile}), f = coordinator(p, {...given, events});
    assert.deepEqual(await f.tick(), processed);
    assert.deepEqual(f.finishes().map(a => a.p_action), ['child']);
    assert.equal(findingsOf(f.finishes()[0].p_data), `${LIST}1. Reset fails.\n2. ${long.trim()}\n3. Row 2 is cut.\n1 of 4 findings are not shown, because this start has no room for them. The complete list is saved with the repair. The ones not shown begin:\n4. ${'Long finding. '.repeat(7).trim()}…`);
    p.spec.milestones[0].instruction = 'x'.repeat(30000);
    const full = coordinator(p, {...given, events});
    await full.tick();
    assert.match(block(full).detail, /^Start capacity exceeded: development\.evidence /);
  }
});
// The reviewer writes a finding as long as it needs. Its length stops no repair, also where the text of the project has used
// the whole objective of the start.
test('a repair is never stopped by the length of its findings', async () => {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) {
    const [p, given] = repairing({profile, organization_version}), plain = coordinator(p, {...given, events: []});
    await plain.tick();
    p.clarifications = 'c'.repeat(12000 - [...plain.finishes()[0].p_data.objective].length);
    for (const findings of [['f'.repeat(941)], ['f'.repeat(761), 'g'.repeat(5000)], ['f'.repeat(20000)], ['f'.repeat(9000), 'g'.repeat(8000)]]) {
      const f = coordinator(p, {...given, events: [retry({findings})]});
      assert.deepEqual([await f.tick(), f.finishes().map(a => a.p_action)], [processed, ['child']], JSON.stringify(f.finishes().at(-1)?.p_data).slice(0, 300));
      const text = findingsOf(f.finishes()[0].p_data), whole = findings.every(finding => finding.length <= 5000);
      assert.equal([...f.finishes()[0].p_data.objective].length, 12000);
      if (whole) assert.equal(text, LIST + findings.map((finding, index) => `${index + 1}. ${finding}`).join('\n'));
      else { assert.match(text, new RegExp(`^${LIST.replaceAll('.', '\\.')}${findings.length}\\. ${findings.length > 1 ? 'g' : 'f'}{5000,}…\\nThis is the beginning of one of ${findings.length} findings, `)); assert.equal(JSON.stringify(text).length - 2, 6000); }
    }
  }
});
test('findings that cannot be read are not forgotten: the start waits', async () => {
  const [p, given] = repairing(), f = coordinator(p, {...given, events: Error('timeout')});
  assert.deepEqual(await f.tick(), {claimed: 1, status: 'waiting_for_measurement'});
  assert.match(f.finishes()[0].p_data.detail, /^Start capacity could not be measured: the findings of the pending repair could not be read\./);
});

// ---------------------------------------------------------------------------
// The receipts of the final assessment
// ---------------------------------------------------------------------------
test('receipts that are larger than the evidence of an assessment are a named stop, not an error', async () => {
  const [p, given] = starts.assessment();
  p.preview.browserAcceptance.checks = [{name: 'Move', passed: true, detail: 'x'.repeat(29500)}];
  const f = coordinator(p, given);
  assert.deepEqual(await f.tick(), processed);
  const {detail, impediment, capacity: {checks: [check, ...others]}} = block(f);
  // The builder of the evidence counts it and names the limit it enforces.
  assert.ok(check.chars > 29500 && check.chars < 31000, String(check.chars));
  assert.deepEqual([check, others], [{name: 'assessment.evidence', chars: check.chars, limit: 29000}, []]);
  assert.equal(detail, `Start capacity exceeded: assessment.evidence ${check.chars.toLocaleString('en-US')} of 29,000 characters (${(check.chars - 29000).toLocaleString('en-US')} over).`);
  assert.equal(impediment.impediment, detail);
  assert.deepEqual(f.measured(), [], 'the receipts alone decide');
  // Only a refusal that states both numbers is one for a size.
  for (const numbers of [{chars: 30001}, {limit: 24000}, {}]) {
    const [q, more] = starts.assessment(), g = coordinator(q, {...more, receipts: Object.assign(Error('The receipts cannot be read'), numbers)});
    assert.deepEqual(await g.tick(), {claimed: 1, status: 'error_recorded'});
    assert.deepEqual(g.finishes().map(a => [a.p_action, a.p_data.detail]), [['error', 'Project coordination error: Error; The receipts cannot be read']]);
  }
});
// The checks and the runs of the finished work can take more than its plan could foresee, so it has more room than the plan.
test('the finished work may use 5,000 characters more than its plan was admitted with, and is refused only above them', async () => {
  for (const profile of ['software', 'game']) {
    const [q, admission] = reviewed({profile}), admitted = coordinator(q, admission);
    await admitted.tick();
    const plan = admitted.finishes()[0].p_data.capacity.checks.find(c => c.name === 'assessment.evidence').limit, limit = plan + 5000;
    assert.deepEqual([plan, limit], [24000, 29000]);
    const finished = async (filler, visualReview) => {
      const [p, given] = starts.assessment(), f = coordinator(Object.assign(p, {profile, spec: profile === 'game' ? gamePlan() : softwarePlan()}), given), {outcome} = given.runs[0];
      p.preview.browserAcceptance.checks = [{name: 'Move', passed: true, detail: 'x'.repeat(filler)}];
      outcome.taskId = 'task';
      if (visualReview) outcome.verification.visualReview = {projectId: p.id, headSha: HEAD, contractHash: digest(p.spec.finalContract), passed: true, profiles: Array(6).fill('Seen on this screen.')};
      assert.deepEqual(await f.tick(), processed);
      return f;
    };
    const started = f => { const [{p_action, p_data}] = f.finishes(); assert.equal(p_action, 'child', p_data.detail); return p_data.evidence; };
    const rest = block(await finished(2 * limit)).capacity.checks[0].chars - 2 * limit;
    assert.equal(receipts.jsonbTextSize(started(await finished(limit - rest))), limit);
    assert.deepEqual(block(await finished(limit - rest + 1)).capacity.checks, [{name: 'assessment.evidence', chars: limit + 1, limit}]);
    // A saved visual review is copied while the evidence is not larger than the plan was admitted with. One character more,
    // and the evidence cites it: the plan was admitted without it.
    const copied = started(await finished(0, true)), room = plan - receipts.jsonbTextSize(copied);
    for (const [filler, cited] of [[room, false], [room + 1, true]]) {
      const evidence = started(await finished(filler, true)), {verification} = evidence.finalIntegratedEvidence;
      assert.deepEqual([verification.visualReview === undefined, evidence.visualReviewRef !== undefined], [cited, cited]);
      assert.equal(receipts.jsonbTextSize(evidence) <= limit, true);
    }
  }
});

// ---------------------------------------------------------------------------
// The way back: the database asks for a measurement, and this server composes and measures what it can
// ---------------------------------------------------------------------------
const ask = (p, over = {}) => ({attest: true, kind: 'start_capacity', projectId: p.id, phase: p.phase, milestoneIndex: p.milestone_index, activeMissionId: p.active_mission_id, round: 1, ...over});
async function attested(p, given = {}, {asked = ask(p), answer = {held: true, reason: 'the start does not fit its limits'}} = {}) {
  p.status = 'blocked';
  const f = coordinator(p, {...given, answers: {...given.answers, project_standing_resume_due: {resumed: [], attest: [asked]}, project_standing_resume: answer}});
  assert.deepEqual(await f.tick(), {claimed: 0});
  assert.deepEqual(f.finishes(), [], 'the server changes nothing itself');
  return Object.assign(f, {sent: f.named('project_standing_resume')});
}
const draftMission = (p, {status = 'blocked', result = null, jobs = []} = {}) => ({missions: {[p.active_mission_id]: {mission: {id: p.active_mission_id, status, project_kind: 'specification', project_id: p.id, result}, jobs}}});
const failedDraft = (draft, over = {}) => ({id: randomUUID(), role: 'compose', job_key: 'compose', status: 'failed', result: {rejectedSpecification: draft}, ...over});
const writing = (over = {}) => project({phase: 'specification', ...unapproved, active_mission_id: randomUUID(), ...over});

test('a stopped coding start is measured as the next pass starts it', async () => {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) for (const repair of [false, true]) {
    const [p, given] = repairing({profile, organization_version, detail: 'Start capacity exceeded: development.evidence 31,234 of 30,000 characters (1,234 over, milestone 1).'});
    if (!repair) Object.assign(given, {runs: [], events: []});
    const trial = organization_version === 1 && !repair, benchmark = profile === 'game' && repair && !trial;
    given.answers = {project_provider_mode: trial};
    const scenario = benchmark ? continued(given) : given;
    const {sent, logs} = await onBenchmarkServer(benchmark ? 'production' : undefined, () => attested(p, scenario));
    // The same project in the next pass.
    const next = coordinator({...p, status: 'running', detail: 'The stop was lifted.'}, scenario);
    await onBenchmarkServer(benchmark ? 'production' : undefined, () => next.tick());
    const {objective, evidence} = next.finishes()[0].p_data, {server, ...start} = sent[0].p_evidence;
    assert.deepEqual(continuationOf(evidence), benchmark ? [CONTINUATION.id, CONTINUATION.plan_hash] : [undefined, undefined]);
    assert.equal(objective.includes('\nTrial boundary: '), trial);
    assert.deepEqual([sent.length, sent[0].p_project], [1, p.id]);
    assert.deepEqual(start, {objective, evidence, phase: 'development', build: BUILD});
    assert.deepEqual([server.version, server.fits, server.checks.map(c => c.name)], [1, true, ['development.objective', 'development.evidence', 'development.marker']]);
    assert.ok(logs.some(([, text]) => text === '[Projects] Standing start retry held'), 'a held start is reported');
  }
});
test('a stopped plan is measured wherever it is saved, with the numbers its admission has', async () => {
  for (const profile of ['software', 'game']) for (const organization_version of [0, 1]) {
    const spec = profile === 'game' ? gamePlan() : softwarePlan(), text = JSON.stringify(spec), over = {profile, organization_version};
    const completed = writing(over), admission = coordinator({...completed}, draftMission(completed, {status: 'completed', result: text}));
    await admission.tick();
    const {capacity, spec: saved} = admission.finishes()[0].p_data, waiting = project({phase: 'approval', ...unapproved, spec: saved, ...over});
    for (const [p, given] of [[waiting, {}], [completed, draftMission(completed, {status: 'completed', result: text})]]) {
      const {sent} = await attested(p, given);
      assert.deepEqual(sent, [{p_project: p.id, p_evidence: {server: capacity, phase: p.phase, build: BUILD}}], `${profile} ${p.phase}`);
    }
  }
});
test('a start that only its own pass can compose is answered with the build alone', async () => {
  const text = JSON.stringify(softwarePlan()), invalid = JSON.stringify({...softwarePlan(), requirements: []}), game = JSON.stringify(gamePlan());
  const cases = {
    // The mission worker measures a saved draft itself before its writer goes on with it.
    'a plan whose writer has used its drafts': () => { const p = writing(), job = failedDraft(text); return [p, draftMission(p, {jobs: [job, {...job, id: randomUUID(), role: 'review', status: 'waiting'}]})]; },
    'a game plan whose writer has used its drafts': () => { const p = writing({profile: 'game'}); return [p, draftMission(p, {jobs: [failedDraft(game)]})]; },
    'a revision that has used its drafts': () => { const p = writing({organization_version: 1}); return [p, draftMission(p, {jobs: [{...failedDraft(text), status: 'completed'}, failedDraft(text, {role: 'revise', job_key: 'revise'})]})]; },
    research: () => [starts.research()[0], {}], specification: () => [starts.specification()[0], {}], assessment: () => starts.assessment(),
    'a coding start that is running': () => { const p = project({active_mission_id: randomUUID()}); return [p, {}]; },
    'a completed plan that is not valid': () => { const p = writing(); return [p, draftMission(p, {status: 'completed', result: invalid})]; },
    'a completed mission without a result': () => { const p = writing(); return [p, draftMission(p, {status: 'completed'})]; },
    'a draft that is not valid': () => { const p = writing(); return [p, draftMission(p, {jobs: [failedDraft(invalid)]})]; },
    'a game draft without a game': () => { const p = writing({profile: 'game'}); return [p, draftMission(p, {jobs: [failedDraft(text)]})]; },
    'a failure without a draft': () => { const p = writing(); return [p, draftMission(p, {jobs: [failedDraft(undefined)]})]; },
    'a failed review': () => { const p = writing(); return [p, draftMission(p, {jobs: [failedDraft(text, {role: 'review'})]})]; },
    'two failed jobs': () => { const p = writing(); return [p, draftMission(p, {jobs: [failedDraft(text), failedDraft(text)]})]; },
    'a writer that still works': () => { const p = writing(); return [p, draftMission(p, {status: 'running', jobs: [failedDraft(text)]})]; },
    // Only the result of a completed mission is the plan of this phase.
    'a blocked mission that holds the plan of an earlier pass': () => { const p = writing(); return [p, draftMission(p, {result: text, jobs: [failedDraft(text)]})]; },
    'a running mission that holds the plan of an earlier pass': () => { const p = writing(); return [p, draftMission(p, {status: 'running', result: text, jobs: [failedDraft(text)]})]; },
    'a plan that is missing': () => [project({phase: 'approval', ...unapproved}), {}],
  };
  for (const [name, make] of Object.entries(cases)) {
    const [p, given] = make(), {sent} = await attested(p, given);
    assert.deepEqual(sent, [{p_project: p.id, p_evidence: {phase: p.phase, build: BUILD}}], name);
  }
});
test('nothing is sent when the start was not measured, the phase has changed or the build is not known', async () => {
  const silent = async (p, given, options, report) => {
    const {sent, logs} = await attested(p, given, options);
    assert.deepEqual(sent, []);
    assert.ok(logs.some(([level, text, detail]) => level === 'warn' && report.test(text + ' ' + (detail?.reason ?? ''))), JSON.stringify(logs));
  };
  for (const measure of Object.values(outages)) for (const p of [project(), project({phase: 'approval'})])
    await silent(p, {measure}, {}, /^\[Projects\] Standing start measurement unavailable Start capacity could not be measured: /);
  await silent(...repairing().map((x, i) => i ? {...x, events: Error('timeout')} : x), {}, /measurement unavailable .*findings of the pending repair/);
  await silent(project({organization_version: 1}), {strategy: Error('Project management direction unavailable')}, {}, /measurement unavailable .*Project management direction unavailable/);
  const moved = project({phase: 'assessment'});
  await silent(moved, {}, {asked: ask(moved, {phase: 'development'})}, /measurement unavailable The project left the phase of this stop/);
  for (const build of [undefined, '', 'main', BUILD.slice(1), BUILD.toUpperCase()]) await silent(project(), {build}, {}, /needs the commit of this build/);
});
test('a lifted stop is reported as a round of the batch', async () => {
  const p = project(), {logs} = await attested(p, {}, {answer: {resumed: true, projectId: p.id, kind: 'start_capacity', managerId: null, round: 2}});
  assert.ok(logs.some(([level, text, detail]) => level === 'info' && text === '[Projects] Standing retry started' && detail.project === p.id && detail.kind === 'start_capacity' && detail.round === 2));
});
