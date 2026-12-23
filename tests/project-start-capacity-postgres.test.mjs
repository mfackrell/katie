import test, {after, afterEach, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';
import {postgresClient} from './helpers/lifecycle-qualification-adapters.mjs';
import {measuredStart} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {MIGRATION as NEGATIVE_OUTCOMES, claimAssignment, decide, elapse, events, one, scalar, seed, stored, tick} from './helpers/negative-outcomes-lifecycle.mjs';
import {projectMarker} from '../scripts/project-context.mjs';

// The project worker and the measuring database function, together. The worker composes and measures each start on an
// isolated PostgreSQL that holds production's functions with the start capacity migration, and what then really starts
// is compared with what was measured before: the objective, the evidence, the input of the coding agent and the marker
// of its request. Synthetic rows only; no real identifiers.
const read = file => readFileSync(file, 'utf8');
const FILES = ['tests/fixtures/negative-outcomes-release.sql', NEGATIVE_OUTCOMES, 'tests/fixtures/negative-outcomes-scenarios.sql',
  'tests/fixtures/start-capacity-schema.sql', 'supabase/migrations/20261222110000_start_capacity.sql'];
// The scan that asks the server for its measurements, as its migration defines it.
const SCAN = read('supabase/migrations/20261220040000_standing_recovery_precision.sql').match(/create or replace function public\.project_standing_resume_due\(\)[\s\S]*?\nend \$(\w*)\$;/)[0];
const BUILD = 'c'.repeat(40), HEAD = '7'.repeat(40), PROFILES = ['software', 'game'];

let cluster, db;
before(async () => {
  cluster = await startCluster('project-start-capacity-');
  const admin = await cluster.connect();
  await admin.query('create role anon nologin; create role authenticated nologin; create role service_role nologin');
  await admin.query('create database starts template template0');
  db = await cluster.connect('starts');
  for (const file of FILES) await db.query(read(file));
  await db.query(SCAN);
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

// ---------------------------------------------------------------------------
// The real worker on this database
// ---------------------------------------------------------------------------
// The calls that decide a start run in PostgreSQL. The other upkeep of a pass finds nothing to do.
const DATABASE = new Set(['claim_work_project', 'project_provider_mode', 'project_org_schedule', 'project_org_manager_attention',
  'finish_work_project', 'project_start_measure', 'project_standing_resume_due', 'project_standing_resume']);
const calls = [], answers = [];
// The other tests of the project worker run without a database. The answer they use instead has to be this one.
async function standIn(args) {
  const p = await saved(args.p_project), limit = await scalar(db, `select min((a.config->>'maxInputChars')::integer) from project_organization_nodes n
    join managed_agents a on a.id=n.agent_id where n.project_id=$1 and 'development'=any(n.tools) and n.kind='worker'`, [p.id]);
  const queued = await one(db, `select w.contract,c.contract->>'instruction' instruction,c.contract->'paths' paths from project_work_packages w
    join project_worker_contracts c on c.package_id=w.id and c.role='development' where w.project_id=$1 and w.milestone_index=$2 and w.scope_hash=$3 and w.status='queued'`,
  [p.id, args.p_milestone ?? p.milestone_index, p.approved_hash]);
  return measuredStart(p, args, {package: queued, agentLimit: limit, inputLimit: limit, assessmentCap: Number(await scalar(db, 'select benchmark_project_assessment_cap($1)', [p.id]))});
}
afterEach(() => { for (const {args, expected, data} of answers.splice(0)) assert.deepEqual(expected, data, 'the stand-in answers differently: ' + JSON.stringify(args).slice(0, 300)); });
const client = () => {
  const wire = postgresClient(db);
  return {from: wire.from, rpc: async (name, args = {}) => {
    if (!DATABASE.has(name)) return {data: name === 'project_dispatch_recovery_candidates' ? [] : null, error: null};
    const expected = name === 'project_start_measure' ? await standIn(args) : null, {data, error} = await wire.rpc(name, args);
    calls.push({name, args: structuredClone(args), data, error});
    if (expected) answers.push({args, expected, data});
    // The data API answers an error with its complete body.
    return {data, error: error && {message: JSON.stringify({code: error.code, details: null, hint: null, message: error.message})}};
  }};
};
const none = async () => null;
const load = modules({
  '@/lib/data/supabase/admin': {getSupabaseAdminClient: client},
  '@/lib/agents/store': {readTask: async id => ({id})},
  '@/lib/agents/development': {dispatchOwnerRenewedNativeDevelopment: async () => false, recoverUnusedNativeStartup: async () => false, maintainDeliveryAuthorizations: none},
  '@/lib/projects/preview': {advanceDeployedPreview: none, verifyDeployedPreview: none, PreviewAccessUnavailable: class extends Error {}},
  '@/lib/projects/release': {runProjectRelease: none},
  '@/lib/projects/specialist-dispatch': {runSpecialistResourceBatch: none},
  '@octokit/rest': {Octokit: class { constructor() { throw Error('The repository was read'); }}},
});
const {runProjectBatch} = load('@/lib/projects/worker'), {getDevelopmentProjectContext} = load('@/lib/projects/store'), {singleIncrement} = load('@/lib/projects/contract');
const {developmentBinding, developmentStart, measureStart, packageStartCapacity, planCapacity, projectMarkerContext, projectSource, strategyExcess} = load('@/lib/projects/start-capacity');
// One pass of the worker: its result, its calls to the database and what it reported.
async function pass() {
  const from = calls.length, logs = [], saved = {}, sha = process.env.VERCEL_GIT_COMMIT_SHA;
  for (const level of ['error', 'warn', 'info']) { saved[level] = console[level]; console[level] = (...args) => logs.push(args); }
  process.env.VERCEL_GIT_COMMIT_SHA = BUILD;
  try {
    const result = await runProjectBatch(), made = calls.slice(from), named = name => made.filter(c => c.name === name);
    return {result, logs, named, finishes: named('finish_work_project').map(c => c.args)};
  } finally { Object.assign(console, saved); if (sha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA; else process.env.VERCEL_GIT_COMMIT_SHA = sha; }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------
// Texts with characters of more than one byte: the marker counts bytes, every other size counts characters.
const browser = stage => ({path: '/counter', scenarios: [`Stage ${stage} opens`, 'The count grows'].map(name => ({name,
  steps: [{action: 'click', selector: '#increment'}, {action: 'expectText', selector: '#count', value: 'Zähler: 1 — „ungerade“'}]}))});
// A Project Director that leads the workers itself has one milestone; a reporting line has two.
function plan(profile, shape) {
  const fixture = gameFixture(), final = profile === 'game' ? fixture.contract : browser(2), contracts = shape === 'direct' ? [final] : [browser(1), final];
  fixture.game.rules.sources[0].reference = 'The brief of the owner — „Zähler“';
  return {name: 'Counter', summary: 'A small counter', requirements: ['The counter fits a narrow screen', 'Every click counts once — „genau einmal“'], allowedPaths: fixture.allowedPaths,
    milestones: contracts.map((contract, i) => ({title: 'Stage ' + (i + 1), instruction: `Build stage ${i + 1}.\nKeep every earlier rule.`, contract})), finalContract: final,
    ...(profile === 'game' ? {game: fixture.game} : {})};
}

// The third agent of a game project is the pinned specialist of its owner.
const specialist = id => stored(db, `insert into game_specialist_bindings(actor_id,agent_id,definition_version,config_hash)
  select p.actor_id,a.id,a.version,encode(sha256(convert_to(project_canonical(a.config),'UTF8')),'hex') from work_projects p join managed_agents a on a.id=p.team[3] where p.id=$1`, [id]);
// The seeded project as it is before the given phase starts: the work it had finished is removed.
async function projectIn(phase, {profile, shape}) {
  await stored(db, "update work_projects set status='stopped',lease=null,lease_until=null where status not in ('completed','stopped','failed')");
  await stored(db, "update agent_missions set status='stopped' where status not in ('completed','stopped','blocked')");
  const ids = await seed(db, {shape, state: null}), missions = 'select id from agent_missions where project_id=$1', jobs = `select id from mission_assignments where mission_id in (${missions})`;
  for (const rows of ['project_worker_admissions where contract_id in (select id from project_worker_contracts where project_id=$1)', 'project_worker_contracts where project_id=$1',
    'project_work_package_attempts where package_id in (select id from project_work_packages where project_id=$1)', 'project_work_packages where project_id=$1',
    'project_runs where project_id=$1', 'project_organization_decisions where project_id=$1', `project_organization_assignments where assignment_id in (${jobs})`,
    `agent_tasks where id in (${jobs})`, `mission_assignments where mission_id in (${missions})`, 'agent_missions where project_id=$1']) await stored(db, 'delete from ' + rows, [ids.project]);
  await stored(db, `update work_projects set phase=$2,profile=$3,team=$4,status='running',spec=null,approval_hash=null,approved_hash=null,verified_sha=null,preview=null,
    milestone_index=0,cycles=0,active_mission_id=null where id=$1`, [ids.project, phase, profile, [ids.agents.developer, ids.agents.reviewer, ids.agents.manager]]);
  await specialist(ids.project);
  // A trigger of the release writes the completion contract of a project with its first write.
  await db.query('update work_projects set updated_at=now() where id=$1', [ids.project]);
  return ids;
}
const saved = id => scalar(db, 'select to_jsonb(p) p from work_projects p where p.id=$1', [id]);
const finish = async (id, action, data) => scalar(db, 'select finish_work_project($1,$2,$3,$4)',
  [id, await scalar(db, "update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1 returning lease", [id]), action, data]);
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
// The command of a manager that commissions the coding package of the first milestone.
function packageCommand(ids) {
  const task = (role, capability, paths, contextChars) => ({capability, objective: 'The ' + role + ' of the package', instruction: `Do the ${role} of the package within app/counter/.\nKeep every rule — „genau einmal“.`,
    deliverable: 'The ' + role + ' result', acceptance: [{criterion: 'The result answers the assignment', evidence: 'One cited check'}], paths, inventory: [{item: 'The package evidence', contextChars}],
    parentObjective: ids.managerObjective, estimate: {basis: 'declared_inventory', tokens: 30000, seconds: 600, rationale: 'One bounded assignment.', uncertainty: 'Low.'},
    tokens: role === 'development' ? 90000 : 30000, deadline: later(5), maxAssignments: 1});
  return {action: 'commission_package', milestoneIndex: 0, objective: 'Implement the approved counter', deliverables: ['The approved counter'], interfaces: [],
    acceptance: ['The counter fits a 390px wide screen', 'Every click counts once'], paths: ['app/counter/'], dependencies: [], tokens: 160000, ceilingMicrousd: 20000000, deadline: later(6),
    maxAttempts: 2, workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer,
    tasks: {development: task('development', 'development', ['app/counter/page.tsx', 'app/counter/engine.ts'], 9000), compose: task('compose', 'analysis', [], 4000), review: task('review', 'analysis', [], 4000)}};
}
async function session(node, commands) {
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, node, 'the responsible manager is asked: ' + JSON.stringify(asked));
  await decide(db, commands);
}
// A reviewed plan is measured with the project text it has. Only a draft leaves room for a longer one.
const REVIEWED = {projectText: 0};
/** A project whose plan was measured, stored and approved. */
async function approvedPlan({profile, shape}) {
  const ids = await projectIn('specification', {profile, shape}), spec = plan(profile, shape), mission = await scalar(db, 'select gen_random_uuid()');
  await stored(db, `insert into agent_missions(id,objective,team,status,project_id,project_kind,deadline,created_at,updated_at)
    values($1,'Write the plan.',(select jsonb_agg(to_jsonb(a)) from managed_agents a where a.id in ($3,$4)),'completed',$2,'specification',now()+interval '1 hour',now(),now())`,
  [mission, ids.project, ids.agents.developer, ids.agents.reviewer]);
  await stored(db, `insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,result,detail)
    values(gen_random_uuid(),$1,'compose','compose',$2,'Write the plan.','completed',1,jsonb_build_object('text',$3::text),'Composed')`, [mission, ids.agents.developer, JSON.stringify(spec)]);
  await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  ids.admitted = await planCapacity(client(), await saved(ids.project), spec, REVIEWED);
  assert.equal(await finish(ids.project, 'spec', {spec, baseline: HEAD, detail: 'The plan is ready.', capacity: ids.admitted}), true);
  assert.deepEqual([(await saved(ids.project)).phase, (await saved(ids.project)).status], ['development', 'running'], 'the standing authorization approved the scope');
  return ids;
}
/** The approved scope goes down the reporting line, and the manager of the developer commissions the coding package. */
async function commission(ids, shape, command) {
  const grant = nodeId => ({action: 'grant_scope', nodeId, paths: ['app/counter/']});
  if (shape === 'hierarchy') await session(ids.root, [grant(ids.manager)]);
  await session(ids.manager, [grant(ids.developer)]);
  await stored(db, 'update project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  await session(ids.manager, [command]);
}
const sizes = capacity => Object.fromEntries(capacity.checks.map(c => [c.name, c.chars]));
const started = async id => one(db, `select m.id,m.objective,m.project_kind,length(m.objective) objective_chars,length(m.project_evidence::text) evidence_chars,m.project_evidence
  from work_projects p join agent_missions m on m.id=p.active_mission_id where p.id=$1`, [id]);

// ---------------------------------------------------------------------------
// The stand-in of the tests that have no database
// ---------------------------------------------------------------------------
test('the stand-in answers every kind of call as the database does, for a start that is due and for a later one', async () => {
  const PHASES = ['research', 'specification', 'development', 'assessment'], MILESTONES = [null, 0], OBJECTIVE = 'Count — „genau einmal“ 𝄞', database = client();
  // The last character of these texts is one character for the database and two units of a JavaScript string.
  const EVIDENCE = [{}, {reviewedResearch: 'Two sources — „vollständig“ 𝄞'}, {savedSpecificationCheckpoint: {sourceHash: 'a'.repeat(64)}}, {completionContract: 'replaced', specificationBudget: 'replaced'}];
  const ask = (id, p_kind, p_evidence, p_milestone, p_command) => database.rpc('project_start_measure', {p_project: id, p_kind, p_objective: OBJECTIVE, p_evidence, p_command, p_milestone});
  const every = async ({project: id}, command) => {
    for (const phase of PHASES) {
      await stored(db, 'update work_projects set phase=$2 where id=$1', [id, phase]);
      for (const kind of PHASES) for (const evidence of EVIDENCE) for (const milestone of MILESTONES) await ask(id, kind, evidence, milestone, null);
      if (command) await ask(id, 'development', {}, null, command);
    }
  };
  for (const [profile, shape] of [['software', 'hierarchy'], ['game', 'direct']]) {
    const early = await projectIn('research', {profile, shape}), waiting = await saved(early.project);
    // The plan command of a Project Director, in the starts that will repeat it.
    const strategy = await one(db, 'select purpose,direction,outcomes,milestones,organizations from project_organization_plans where node_id=$1', [early.root]);
    assert.equal(await strategyExcess(database, waiting, strategy), null, profile);
    assert.deepEqual((await strategyExcess(database, waiting, {...strategy, direction: 'x'.repeat(12000)})).checks.map(c => c.name),
      ['specification.objective', 'development.objective', 'development.input', 'assessment.objective'], profile);
    await every(early);

    const ids = await approvedPlan({profile, shape}), command = packageCommand(ids);
    await every(ids, command);
    await stored(db, "update work_projects set phase='development' where id=$1", [ids.project]);
    await commission(ids, shape, command);
    await every(ids, command);
  }
  // The answers are compared after the test, like those of every other test.
  assert.equal(answers.filter(({args}) => args.p_objective === OBJECTIVE).length, 2 * PHASES.length * (3 * PHASES.length * EVIDENCE.length * MILESTONES.length + 2));
});

// ---------------------------------------------------------------------------
// What was measured is what starts
// ---------------------------------------------------------------------------
test('the coding start that the worker makes has exactly the measured sizes, and not more than the approved plan was admitted with', async () => {
  for (const profile of PROFILES) for (const shape of ['direct', 'hierarchy']) {
    const label = profile + ' ' + shape, ids = await approvedPlan({profile, shape}), command = packageCommand(ids);
    // The approval changes no number.
    assert.deepEqual(await planCapacity(client(), await saved(ids.project), plan(profile, shape), REVIEWED), ids.admitted, label);
    const proposed = sizes((await packageStartCapacity(client(), await saved(ids.project), command)).proposed);
    await commission(ids, shape, command);
    const waiting = await saved(ids.project), start = developmentStart(waiting, await projectSource(waiting), null);
    const predicted = sizes(await measureStart(client(), waiting, 'development', start.objective, start.evidence));

    const {result, finishes, named, logs} = await pass();
    assert.deepEqual([result, finishes.map(a => a.p_action)], [{claimed: 1, status: 'processed'}, ['child']], label + JSON.stringify([finishes, logs]).slice(0, 600));
    assert.deepEqual(finishes[0].p_data, {kind: 'development', objective: start.objective, evidence: start.evidence ?? {}}, label);
    assert.equal(named('project_start_measure').length, 1, label);
    const mission = await started(ids.project);
    assert.equal(mission.project_kind, 'development', label);
    // The prepared input of the coding agent.
    const claim = await claimAssignment(db);
    assert.equal(claim?.job.role, 'development', label);
    const input = await scalar(db, 'select prepare_mission_development($1,$2)', [claim.job.id, claim.job.lease]);
    // The marker of the coding request, from the binding as the coding run reads it back.
    const models = {codingModel: 'gpt-5.3-codex', reviewModel: 'gpt-5.4'}, context = projectMarkerContext(await getDevelopmentProjectContext(claim.job.id), models);
    assert.deepEqual(projectMarkerContext(developmentBinding(waiting, command.tasks.development.paths), models), context, label);
    const marker = projectMarker(context);
    const bytes = Buffer.from(marker.match(/katie-project: (\S+) -->/)[1], 'base64url').length;
    // A dispatch chooses the model names, up to 40 characters each, and one kind of dispatch names a benchmark contract.
    const widest = bytes + 40 - 'gpt-5.3-codex'.length + 40 - 'gpt-5.4'.length + ',"benchmarkContractHash":""'.length + 64;
    const actual = {'development.objective': mission.objective_chars, 'development.evidence': mission.evidence_chars, 'development.input': [...input].length, 'development.marker': widest};
    assert.deepEqual(predicted, actual, label);

    // The proposal was measured with room for the findings of a repair, where the first start states that there are none.
    assert.deepEqual(proposed, {...actual, 'development.evidence': actual['development.evidence'] + 602 - 'null'.length}, label);
    const admitted = sizes(ids.admitted);
    for (const [name, chars] of Object.entries(actual)) assert.ok(chars <= admitted[name], `${label} ${name}: ${chars} of ${admitted[name]}`);
  }
});

// ---------------------------------------------------------------------------
// A start that does not fit
// ---------------------------------------------------------------------------
const agentLimit = (agent, chars) => stored(db, "update managed_agents set config=jsonb_set(config,'{maxInputChars}',to_jsonb($2::integer)) where id=$1", [agent, chars]);
const stops = async id => (await events(db, id)).filter(e => e.event === 'block').map(e => e.data);
/** The stop of a coding start whose input is over the limit of its agent, until the limit is raised again. Returns the start that follows. */
async function stopHoldAndResume(ids, label) {
  const {project: id} = ids, limit = await scalar(db, "select (config->>'maxInputChars')::integer from managed_agents where id=$1", [ids.agents.developer]);
  const p = await saved(id), start = developmentStart(p, await projectSource(p), null), over = sizes(await measureStart(client(), p, 'development', start.objective, start.evidence))['development.input'] - 1;
  await agentLimit(ids.agents.developer, over);
  const refused = await pass(), {p_data: stop} = refused.finishes[0];
  assert.deepEqual([refused.result, refused.finishes.map(a => a.p_action)], [{claimed: 1, status: 'processed'}, ['block']], label);
  assert.match(stop.detail, new RegExp(`^Start capacity exceeded: (?:.*; )?development\\.input [\\d,]+ of ${over.toLocaleString('en-US')} characters \\([\\d,]+ over, milestone 1\\)\\.$`));
  assert.equal(await started(id), undefined, label + ': no mission is started');
  const [recorded] = (await stops(id)).slice(-1), {status, detail} = await saved(id);
  assert.deepEqual([status, detail, recorded.namedStop, recorded.capacity], ['blocked', stop.detail, 'start_capacity', stop.capacity], label);

  // The stop is measured five minutes later and then once an hour. While the start does not fit, nothing starts.
  const early = await pass();
  assert.deepEqual([early.result, early.named('project_standing_resume')], [{claimed: 0}, []], label);
  await elapse(db, id, 5);
  const held = await pass(), [answered] = held.named('project_standing_resume');
  assert.deepEqual([held.result, answered.data.held, answered.data.kind], [{claimed: 0}, true, 'start_capacity'], label);
  assert.deepEqual([answered.args.p_evidence.build, answered.args.p_evidence.phase, answered.args.p_evidence.server], [BUILD, 'development', stop.capacity], label);
  assert.ok(held.logs.some(([message]) => message === '[Projects] Standing start retry held'), label);
  assert.equal((await saved(id)).status, 'blocked', label);

  await agentLimit(ids.agents.developer, limit);
  await elapse(db, id, 60);
  let next = await pass();
  const [lifted] = next.named('project_standing_resume');
  assert.equal(lifted.data.resumed, true, label + JSON.stringify(lifted.data));
  // The upkeep of a pass runs beside its project, so the project starts in this pass or in the next one.
  if (!next.finishes.length) next = await pass();
  assert.deepEqual(next.finishes.map(a => a.p_action), ['child'], label + ' ' + next.finishes.at(-1)?.p_data.detail);
  const {objective, evidence} = next.finishes[0].p_data;
  assert.deepEqual([objective, evidence], [lifted.args.p_evidence.objective, lifted.args.p_evidence.evidence], label + ': the start is the one that was measured');
  return {...next.finishes[0].p_data, mission: await started(id)};
}

test('a coding start that does not fit stops by name, is measured again by this server and starts once it fits', async () => {
  for (const [profile, shape] of [['software', 'hierarchy'], ['game', 'direct']]) {
    const ids = await approvedPlan({profile, shape});
    await commission(ids, shape, packageCommand(ids));
    const p = await saved(ids.project), {objective, mission} = await stopHoldAndResume(ids, profile);
    assert.equal(objective, developmentStart(p, await projectSource(p), null).objective);
    assert.equal(mission.project_kind, 'development');
  }
});

test('the findings of a repair reach the coding start that follows the decision of the manager, also after a stop for its size', async () => {
  const FINDING = 'The count “jumps” by two on a fast double click.';
  for (const profile of PROFILES) {
    await stored(db, "update work_projects set status='stopped',lease=null,lease_until=null where status not in ('completed','stopped','failed')");
    await stored(db, "update agent_missions set status='stopped' where status not in ('completed','stopped','blocked')");
    // The final assessment of an accepted package failed. The project gets the parts of a plan that every start names.
    const ids = await seed(db, {shape: 'hierarchy'}), {name, summary, requirements, game} = plan(profile, 'direct');
    await stored(db, 'update work_projects set profile=$2,spec=spec||$3::jsonb,team=$4 where id=$1', [ids.project, profile,
      JSON.stringify({name, summary, requirements, allowedPaths: ['app/demo/'], ...(game ? {game} : {})}), [ids.agents.developer, ids.agents.reviewer, ids.agents.manager]]);
    await stored(db, `insert into project_organization_scope_grants(node_id,scope_hash,paths,parent_id) select n.id,p.approved_hash,'{app/demo/}',n.parent_id
      from project_organization_nodes n join work_projects p on p.id=n.project_id where p.id=$1`, [ids.project]);
    await specialist(ids.project);
    await tick(db);
    await stored(db, "update project_work_packages set findings=$2 where id=$1", [ids.package, JSON.stringify([FINDING, 'The reset keeps the old count.'])]);
    const deadline = later(8), contracts = (await db.query('select role,contract from project_worker_contracts where package_id=$1', [ids.package])).rows, capacity = {};
    for (const c of contracts) capacity[c.role] = {deadline, expectedContractHash: await scalar(db, "select encode(sha256(convert_to(project_canonical($1::jsonb),'UTF8')),'hex')", [c.contract])};
    await decide(db, [{action: 'repair_package', packageId: ids.package, capacity}]);
    // The scheduler records the repair in the pass that queues the package again.
    assert.deepEqual((await pass()).finishes, [], profile);
    const [{data: repair}] = await events(db, ids.project, 'retry'), p = await saved(ids.project);
    assert.deepEqual([repair.findings, repair.scopeHash, repair.milestoneIndex], [[FINDING, 'The reset keeps the old count.'], p.approved_hash, 0], profile);
    assert.deepEqual([p.phase, p.status, p.active_mission_id], ['development', 'running', null], profile);

    const {objective, evidence, mission} = await stopHoldAndResume(ids, profile), text = evidence.approvedMilestone.unresolvedFindings;
    assert.ok(text.includes(`TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n1. ${FINDING}\n2. The reset keeps the old count.`), text);
    // The coding starts from the verified head of the finished work.
    const {binding} = await one(db, 'select binding from project_runs where mission_id=$1', [mission.id]), measured = developmentBinding(p, binding.allowedPaths);
    assert.deepEqual([binding.baseSha, binding.baselineSha], [p.verified_sha, p.baseline_sha]);
    // The server adds the game of the plan when it reads the binding.
    delete measured.game; delete measured.gameFinal;
    assert.deepEqual({...measured, scopeHash: p.approved_hash}, binding, profile);
    // The text of the project detail is not a finding.
    assert.doesNotMatch(objective + JSON.stringify(evidence), /Start capacity exceeded|bounded correction/);
  }
});

test('the starts before the coding and the reviewed plan are measured as the database stores them', async () => {
  for (const [profile, shape] of [['game', 'hierarchy'], ['software', 'direct']]) {
    const ids = await projectIn('research', {profile, shape}), {project: id} = ids, spec = plan(profile, shape);
    // Without a repository the plan waits for one before its scope can be approved.
    await stored(db, 'update work_projects set repository_id=null,repository_full_name=null where id=$1', [id]);
    // The mission ends with its reviewed result. Its managers have nothing left to decide.
    const complete = async (mission, result) => {
      await stored(db, 'update project_organization_nodes set decision_needed=false where project_id=$1', [id]);
      await stored(db, "update mission_assignments set status='completed',result=$2 where mission_id=$1", [mission, JSON.stringify({text: result})]);
      await stored(db, "update agent_missions set status='completed',result=$2 where id=$1", [mission, result]);
    };
    const next = async action => {
      const {finishes, named, logs} = await pass();
      assert.deepEqual(finishes.map(a => a.p_action), [action], `${profile} ${JSON.stringify([finishes.at(-1)?.p_data, logs]).slice(0, 600)}`);
      return {data: finishes[0].p_data, measured: named('project_start_measure').map(c => c.data)};
    };
    for (const phase of ['research', 'specification']) {
      const {data, measured} = await next('child'), mission = await started(id);
      assert.deepEqual([data.kind, mission.project_kind, measured.length], [phase, phase, 1]);
      assert.deepEqual([mission.objective, mission.objective_chars, mission.evidence_chars], [data.objective, measured[0].objective.chars, measured[0].evidence.chars], profile + ' ' + phase);
      assert.equal(/SIZE OF THE PLAN/.test(mission.objective), phase === 'specification', 'the writer learns the size of a plan');
      if (phase === 'research') { await complete(mission.id, 'Reviewed research — „vollständig“.'); await next('advance'); }
      else await complete(mission.id, JSON.stringify(spec));
    }

    // The reviewed plan does not fit while an agent takes less text than its starts need.
    const limit = (await scalar(db, "select min((config->>'maxInputChars')::integer) from managed_agents where id=any($1::uuid[])", [Object.values(ids.agents)]));
    await agentLimit(ids.agents.developer, 3000);
    const {data: stop} = await next('block');
    assert.match(stop.detail, /^Start capacity exceeded: .*development\.input [\d,]+ of 3,000 characters/);
    assert.deepEqual([(await stops(id)).at(-1).namedStop, (await saved(id)).spec], ['start_capacity', null], profile + ': the plan is not stored');
    await elapse(db, id, 5);
    const {named} = await pass(), [held] = named('project_standing_resume');
    assert.deepEqual([held.data.held, held.args.p_evidence], [true, {server: stop.capacity, phase: 'specification', build: BUILD}], profile);

    await agentLimit(ids.agents.developer, limit);
    await elapse(db, id, 60);
    const lifted = await pass();
    assert.equal(lifted.named('project_standing_resume')[0].data.resumed, true, JSON.stringify(lifted.named('project_standing_resume')[0]));
    const kept = lifted.finishes.length ? lifted.finishes[0].p_data : (await next('spec')).data, p = await saved(id);
    // The plan is measured in the form in which it is saved: one package carries its whole contract.
    const whole = singleIncrement(spec);
    assert.deepEqual(kept.capacity, await planCapacity(client(), p, whole, REVIEWED), profile);
    assert.deepEqual([kept.capacity.fits, p.phase, p.status, p.spec], [true, 'approval', 'awaiting_input', whole], profile);
    // The plan that waited for its repository is measured again before its scope is offered.
    await stored(db, "update work_projects set status='running' where id=$1", [id]);
    assert.deepEqual((await next('spec')).data.capacity, kept.capacity, profile);
  }
});
