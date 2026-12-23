import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';
import {MIGRATION as NEGATIVE_OUTCOMES, claimAssignment, contractHash, decide, elapse, events, failJob, failSession, one, project, reserveCall, resume, scalar, seed, settleCall, stored, tick}
  from './helpers/negative-outcomes-lifecycle.mjs';

// The size of a phase start is known before the start is made. The measurement counts the texts with the functions that
// store and check them, so it and a real start agree at every limit; a plan is stored for approval only with a
// measurement that fits; and a start that does not fit is one named stop that is measured again, resumes when it fits
// and never repeats an attempt that already failed. The functions are the exact bodies of production in an isolated
// PostgreSQL with the release's own scheduler, claim, contracts and triggers. Synthetic rows only; no real identifiers.
const read = file => readFileSync(file, 'utf8');
const RELEASE = 'tests/fixtures/negative-outcomes-release.sql', SCENARIOS = 'tests/fixtures/negative-outcomes-scenarios.sql';
const FIXTURE = 'tests/fixtures/start-capacity-schema.sql', CAPACITY = 'supabase/migrations/20261222110000_start_capacity.sql';
const SHAPES = ['direct', 'hierarchy'];
const BUILD = 'a'.repeat(40), NEXT_BUILD = 'b'.repeat(40), HEAD = '7'.repeat(40);
const OVER = 'Start capacity exceeded: development.evidence 43,370 of 30,000 characters (13,370 over, milestone 1).';
// The same numbers as the mission worker saves them of a draft that goes back to its writer at once.
const QUEUED = OVER.replace('Start capacity exceeded', 'Specification draft does not fit its start');

let cluster, admin;
const databases = {};
before(async () => {
  cluster = await startCluster('start-capacity-');
  admin = await cluster.connect();
  await admin.query('create role anon nologin; create role authenticated nologin; create role service_role nologin');
  await admin.query('create database before_capacity template template0');
  const db = await cluster.connect('before_capacity');
  for (const file of [RELEASE, NEGATIVE_OUTCOMES, SCENARIOS, FIXTURE]) await db.query(read(file));
  await db.end();
  await admin.query('create database after_capacity template before_capacity');
  for (const name of ['before', 'after']) databases[name] = await cluster.connect(name + '_capacity');
  await databases.after.query(read(CAPACITY));
}, {timeout: 120000});
// Production before the migration ('before') or after it ('after'). Every scenario makes its own project there. The work
// of earlier scenarios is stopped, so that neither the project worker nor the mission worker finds it.
const fresh = async (template = 'after') => {
  const db = databases[template];
  await stored(db, "update work_projects set status='stopped',lease=null,lease_until=null where status not in ('completed','stopped','failed')");
  await stored(db, "update agent_missions set status='stopped' where status not in ('completed','stopped','blocked')");
  return db;
};
after(async () => { await cluster?.stop(); });

// What one check changes is rolled back, so that many checks run on one copy.
const within = async (db, check) => {
  await db.query('begin');
  try { return await check(); } finally { await db.query('rollback'); }
};
const refused = (promise, message) => assert.rejects(promise, error => { assert.match(error.message, message); return true; });

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------
// pg_get_functiondef of the functions the migration changes, as production defines them before it.
const PREDECESSORS = {
  finish_work_project: 'd60896c6e4abe64f7166e65057ab2300', finish_work_project_lifecycle: '5be73ac0b09b98319a6f69d659a1930a',
  prepare_mission_development: '08737931fdfe45ab705638c68ec39231',
  project_org_named_stop_kind: '2ee7326868b17cd97c86573cbbb465b0', project_org_retained_package_proposal: '2f1625dcda5ae5898a4c4830782ce716',
  project_package_command: '5facd96a060abf6951f39795d90948b5', project_standing_resume: 'f924e4a201f26bb8009078683ad4d3d4',
  recover_game_revision_timeout: '5138310a57eb8b9c43537bc82e037674', recover_game_specification_checkpoint: 'd5fa3a738da3787de16903681fa97325'};
const CREATED = ['project_development_input(text,text,text)', 'project_package_contract(jsonb,jsonb)', 'project_plan_capacity_valid(jsonb)',
  'project_specification_budget(integer,bigint,text,text)', 'project_start_evidence(jsonb,text,text,jsonb)', 'project_start_goal(text,jsonb,integer)',
  'project_start_measure(uuid,text,text,jsonb,jsonb,integer)', 'project_start_package_text(jsonb,integer)'];
// Everything of a function that a changed body must leave alone.
const catalog = async db => Object.fromEntries((await db.query(`select p.oid::regprocedure::text name,md5(pg_get_functiondef(p.oid)) body,
   jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proparallel,p.proisstrict,p.proleakproof,p.procost,p.prorows,
    l.lanname,pg_get_function_result(p.oid),pg_get_function_arguments(p.oid),p.proconfig,p.proacl::text) rest
  from pg_proc p join pg_language l on l.oid=p.prolang where p.pronamespace='public'::regnamespace and p.prokind='f'`)).rows
  .map(({name, body, rest}) => [name, {body, rest}]));

test('the migration is one transaction that grants only its own functions and changes no data', () => {
  const sql = read(CAPACITY);
  assert.match(sql, /^begin;$/m);
  assert.match(sql, /^commit;\s*$/m);
  assert.deepEqual([...sql.matchAll(/^create or replace function public\.(\w+)/gm)].map(m => m[1]).sort(), CREATED.map(f => f.split('(')[0]).sort());
  const listed = verb => sql.match(new RegExp(`^${verb} function ([\\s\\S]*?);$`, 'm'))[1];
  assert.match(listed('revoke all on'), / from public,anon,authenticated$/);
  assert.match(listed('grant execute on'), / to service_role$/);
  for (const name of CREATED) for (const verb of ['revoke all on', 'grant execute on']) assert.ok(listed(verb).includes('public.' + name), `${verb} ${name}`);
  assert.equal(sql.match(/^\s*grant\s/gim).length, 1);
  assert.doesNotMatch(sql, /^(insert|update|delete|alter|drop|truncate)\b/im, 'no data and no other object changes');
});

test('the migration changes the bodies of nine production functions, nothing else of them and no other function, and can run again', async () => {
  await databases.before.end();
  await admin.query('create database migrated_capacity template before_capacity');
  databases.before = await cluster.connect('before_capacity');
  const db = await cluster.connect('migrated_capacity'), prior = await catalog(db);
  const named = (all, name) => Object.entries(all).filter(([signature]) => signature.startsWith(name + '('));
  for (const [name, body] of Object.entries(PREDECESSORS)) assert.deepEqual(named(prior, name).map(([, f]) => f.body), [body], name + ' is the body of production');
  await db.query(read(CAPACITY));
  const next = await catalog(db);
  const changed = Object.keys(next).filter(name => prior[name] && prior[name].body !== next[name].body);
  assert.deepEqual(changed.map(name => name.split('(')[0]).sort(), Object.keys(PREDECESSORS).sort());
  for (const name of Object.keys(prior)) assert.deepEqual(next[name].rest, prior[name].rest, name + ' keeps its owner, security, volatility, settings and rights');
  assert.deepEqual(Object.keys(next).filter(name => !prior[name]).sort(), CREATED);
  for (const name of CREATED) {
    const [owner, definer, volatility, , , , , , , , , config, acl] = next[name].rest, measure = name.startsWith('project_start_measure');
    assert.deepEqual({owner, definer, volatility, config}, {owner: 'postgres', definer: measure, volatility: measure ? 's' : 'i', config: ['search_path=public, pg_temp']}, name);
    assert.equal(acl, '{postgres=X/postgres,service_role=X/postgres}', name);
  }
  await db.query(read(CAPACITY));
  assert.deepEqual(await catalog(db), next, 'a second run changes nothing');
});

// One fragment of every place the migration changes, and the name it reports when that place is not as expected.
const PLACES = [
  ['finish_work_project_lifecycle', '||wp.contract::text;', 'finish_work_project_lifecycle package section'],
  ['finish_work_project_lifecycle', "'Approved specification is immutable';end if;", 'finish_work_project_lifecycle plan capacity'],
  ['finish_work_project', "p.completion_contract->>'stoppingCondition')));", 'finish_work_project child evidence'],
  ['finish_work_project', "'recoveryKey',spec_recovery_key)));", 'finish_work_project specification budget'],
  ['prepare_mission_development', "coalesce(evidence,'None.');", 'prepare_mission_development input'],
  ['project_org_retained_package_proposal', '||contract::text)>12000', 'project_org_retained_package_proposal package section'],
  ['project_package_command', "'maxAttempts',c->'maxAttempts');", 'project_package_command contract'],
  ['project_org_named_stop_kind', "verified: %' then 'lifecycle_job_failed'", 'project_org_named_stop_kind'],
  ['project_standing_resume', "'Project coordination failed' then kind", 'project_standing_resume kind order'],
  ['project_standing_resume', "kind<>'management_unchanged' and not named_changed", 'project_standing_resume named wait'],
  ['project_standing_resume', "'missionWindow',restored));", 'project_standing_resume recorded measurement'],
  ['project_standing_resume', '-- The mission whose window the stop suspended', 'project_standing_resume start capacity'],
  ['recover_game_specification_checkpoint', "now()+interval '10 minutes' THEN RETURN false", 'recover_game_specification_checkpoint covered writer'],
  ['recover_game_revision_timeout', 'approved_hash is not null then return false', 'recover_game_revision_timeout covered writer']];
test('a function that is not as production defines it stops the migration by name', async () => {
  const db = await fresh('before'), statements = read(CAPACITY).replace(/^begin;$/m, '').replace(/^commit;\s*$/m, '');
  for (const [name, fragment, what] of PLACES) await within(db, async () => {
    const definition = await scalar(db, "select pg_get_functiondef(p.oid) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1", [name]);
    const at = definition.lastIndexOf(fragment);
    assert.ok(at > 0, `${name} contains ${fragment}`);
    await db.query(definition.slice(0, at) + ' ' + fragment.replace(' ', '  ') + definition.slice(at + fragment.length));
    await refused(db.query(statements), new RegExp('^Unexpected predecessor of ' + what + '$'));
  });
});

// ---------------------------------------------------------------------------
// Projects in the phase a check needs, and the calls of the project worker
// ---------------------------------------------------------------------------
// The seeded project before the given phase started: its finished work is removed.
async function projectIn(db, phase, {shape = 'direct', covered = true} = {}) {
  const ids = await seed(db, {shape, covered, state: null}), missions = 'select id from agent_missions where project_id=$1';
  const jobs = `select id from mission_assignments where mission_id in (${missions})`, packages = 'select id from project_work_packages where project_id=$1';
  for (const sql of [
    'delete from project_worker_admissions where contract_id in (select id from project_worker_contracts where project_id=$1)',
    'delete from project_worker_contracts where project_id=$1', `delete from project_work_package_attempts where package_id in (${packages})`,
    'delete from project_work_packages where project_id=$1', 'delete from project_runs where project_id=$1',
    'delete from project_organization_decisions where project_id=$1', `delete from project_organization_assignments where assignment_id in (${jobs})`,
    `delete from agent_tasks where id in (${jobs})`, `delete from mission_assignments where mission_id in (${missions})`,
    'delete from agent_missions where project_id=$1']) await stored(db, sql, [ids.project]);
  await stored(db, `update work_projects set phase=$2,team=$3,status='running',spec=null,approval_hash=null,approved_hash=null,verified_sha=null,preview=null,
    milestone_index=0,cycles=0,active_mission_id=null where id=$1`, [ids.project, phase, [ids.agents.developer, ids.agents.reviewer]]);
  // The release's own trigger writes the completion contract of a project with its first write.
  await db.query('update work_projects set updated_at=now() where id=$1', [ids.project]);
  return ids;
}
// A rewrite of stored rows inside the transaction of within().
const rewrite = async (db, sql, args) => {
  await db.query('set local session_replication_role=replica');
  await db.query(sql, args);
  await db.query('set local session_replication_role=origin');
};
const agentLimit = (db, agent, limit) => rewrite(db, "update managed_agents set config=jsonb_set(config,'{maxInputChars}',to_jsonb($2::integer)) where id=$1", [agent, limit]);
const lease = (db, id) => scalar(db, "update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1 returning lease", [id]);
const finish = async (db, id, action, data) => scalar(db, 'select finish_work_project($1,$2,$3,$4)', [id, await lease(db, id), action, data]);
const measure = (db, id, kind, objective, evidence, command = null, milestone = null) =>
  scalar(db, 'select project_start_measure($1,$2,$3,$4,$5,$6)', [id, kind, objective, evidence, command, milestone]);
const active = (db, id) => one(db, `select m.*,length(m.objective) objective_chars,length(m.project_evidence::text) evidence_chars
  from work_projects p join agent_missions m on m.id=p.active_mission_id where p.id=$1`, [id]);

// A plan with the given number of milestones, each with its own browser contract, and a measurement of it that fits.
const scenario = name => ({name, steps: [{action: 'expectVisible', selector: '#board'}, {action: 'click', selector: '#cell-0'}]});
const plan = (milestones = 1) => {
  const contracts = Array.from({length: milestones}, (_, i) => ({path: '/demo', scenarios: [scenario(`Stage ${i + 1} opens`), scenario('Moves alternate')]}));
  return {name: 'Demo game', summary: 'A small game', requirements: ['The board fits a narrow screen'], allowedPaths: ['app/demo/'],
    milestones: contracts.map((contract, i) => ({title: 'Stage ' + (i + 1), instruction: 'Build stage ' + (i + 1) + '.', contract})), finalContract: contracts.at(-1)};
};
const CHECKS = {'development.objective': [4443, 12000], 'development.evidence': [26117, 30000], 'development.input': [5557, 16000],
  'development.marker': [21000, 32000], 'assessment.objective': [900, 12000], 'assessment.evidence': [12000, 24000]};
const fitting = (over = {}, extra = {}) => ({version: 1, fits: true, ...extra,
  checks: Object.entries({...CHECKS, ...over}).filter(([, size]) => size).map(([name, [chars, limit]]) => ({name, chars, limit, milestone: 1}))});

// The project with a completed specification mission, whose writer saved the given plan.
async function reviewedPlan(db, ids, spec) {
  const mission = await scalar(db, 'select gen_random_uuid()'), job = await scalar(db, 'select gen_random_uuid()');
  await stored(db, `insert into agent_missions(id,objective,team,status,project_id,project_kind,deadline,created_at,updated_at)
    values($1,'Write the plan.',(select jsonb_agg(to_jsonb(a)) from managed_agents a where a.id in ($3,$4)),'completed',$2,'specification',now()+interval '1 hour',now(),now())`,
  [mission, ids.project, ids.agents.developer, ids.agents.reviewer]);
  await stored(db, `insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,result,detail)
    values($1,$2,'compose','compose',$3,'Write the plan.','completed',1,jsonb_build_object('text',$4::text),'Composed')`, [job, mission, ids.agents.developer, JSON.stringify(spec)]);
  return {mission, job};
}
// The plan is stored with its measurement. Under the owner's standing authorization its scope is approved at once.
async function approvedPlan(db, {shape = 'direct', covered = true, spec = plan()} = {}) {
  const ids = await projectIn(db, 'specification', {shape, covered}), {mission} = await reviewedPlan(db, ids, spec);
  await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  assert.equal(await finish(db, ids.project, 'spec', {spec, baseline: HEAD, detail: 'The plan is ready.', capacity: fitting()}), true);
  return ids;
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const PACKAGE_ACCEPTANCE = ['The board fits a 390px wide screen', 'Moves alternate between the players'];
// A manager's command that commissions the coding package of a milestone.
function packageCommand(ids, {instruction = 'Implement the approved package within app/demo/.\nKeep every rule.'} = {}) {
  const task = (role, capability, paths, contextChars) => ({capability, objective: 'The ' + role + ' of the package',
    instruction: role === 'development' ? instruction : 'Do the ' + role + ' of the package.', deliverable: 'The ' + role + ' result',
    acceptance: [{criterion: 'The result answers the assignment', evidence: 'One cited check'}], paths, inventory: [{item: 'The package evidence', contextChars}],
    parentObjective: ids.managerObjective, estimate: {basis: 'declared_inventory', tokens: 30000, seconds: 600, rationale: 'One bounded assignment.', uncertainty: 'Low.'},
    tokens: role === 'development' ? 90000 : 30000, deadline: later(5), maxAssignments: 1});
  return {action: 'commission_package', milestoneIndex: 0, objective: 'Implement the approved game', deliverables: ['The approved game'], interfaces: [],
    acceptance: PACKAGE_ACCEPTANCE, paths: ['app/demo/'], dependencies: [], tokens: 160000, ceilingMicrousd: 20000000, deadline: later(6), maxAttempts: 2,
    workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer,
    tasks: {development: task('development', 'development', ['app/demo/page.tsx'], 9000), compose: task('compose', 'analysis', [], 4000), review: task('review', 'analysis', [], 4000)}};
}
// The next management session decides the given commands.
async function session(db, node, commands) {
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, node, 'the responsible manager is asked: ' + JSON.stringify(asked));
  await decide(db, commands);
}
// The approved scope is delegated down the reporting line. The developer's manager is asked for the coding package next,
// and ids.command is the command that commissions it.
async function commissioned(db, {shape = 'direct', command = {}, ...options} = {}) {
  const ids = await approvedPlan(db, {shape, ...options}), grant = nodeId => ({action: 'grant_scope', nodeId, paths: ['app/demo/']});
  if (shape === 'hierarchy') await session(db, ids.root, [grant(ids.manager)]);
  await session(db, ids.manager, [grant(ids.developer)]);
  if (shape === 'hierarchy') await stored(db, 'update project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  ids.command = packageCommand(ids, command);
  return ids;
}

// ---------------------------------------------------------------------------
// The sizes of a start
// ---------------------------------------------------------------------------
const REFUSED = {objective: {development: 'Work package exceeds bounded mission context', other: 'Invalid project milestone'},
  evidence: 'Project evidence exceeds bounded context', agent: 'Objective exceeds saved agent input limit'};
// Text of more than one byte per character: the limits count characters.
const OBJECTIVE = 'ORIGINAL USER OUTCOME — the board stays playable:\n', EVIDENCE = {projectProfile: 'game', note: 'Höhe ≤ 390 px'};
// The start with its objective and evidence filled up to the given sizes, as the measurement counts them.
async function sized(db, id, kind, {objective, evidence}, base = EVIDENCE) {
  const plain = await measure(db, id, kind, OBJECTIVE, {...base, fill: ''});
  return {objective: OBJECTIVE + 'o'.repeat(objective ? objective - plain.objective.chars : 0),
    evidence: {...base, fill: 'e'.repeat(evidence ? evidence - plain.evidence.chars : 0)}};
}
// Starts the phase for real and compares what was stored, or why it was refused, with the measurement made before it.
async function agrees(db, id, kind, start, refusal) {
  const measured = await measure(db, id, kind, start.objective, start.evidence);
  assert.equal(measured.fits, !refusal, `${kind} ${JSON.stringify(measured)}`);
  const real = finish(db, id, 'child', {kind, ...start});
  if (refusal) { await refused(real, new RegExp(refusal)); return measured; }
  assert.equal(await real, true);
  const mission = await active(db, id);
  assert.deepEqual([mission.project_kind, mission.status, mission.objective_chars, mission.evidence_chars],
    [kind, 'running', measured.objective.chars, measured.evidence.chars], kind + ' starts with the measured sizes');
  return {measured, mission};
}
async function boundaries(db, id, kind, base) {
  for (const [part, size, fits] of [['objective', 12000, true], ['objective', 12001, false], ['evidence', 30000, true], ['evidence', 30001, false]])
    await within(db, async () => {
      const start = await sized(db, id, kind, {[part]: size}, base), measured = await measure(db, id, kind, start.objective, start.evidence);
      assert.deepEqual([measured[part].chars, measured[part].limit], [size, part === 'objective' ? 12000 : 30000]);
      await agrees(db, id, kind, start, fits ? null : part === 'evidence' ? REFUSED.evidence : REFUSED.objective[kind] ?? REFUSED.objective.other);
    });
}

test('a research, specification or assessment start is refused exactly when its measurement does not fit', async () => {
  for (const shape of SHAPES) {
    const db = await fresh();
    for (const kind of ['research', 'specification', 'assessment']) {
      const {project: id} = await projectIn(db, kind, {shape});
      await boundaries(db, id, kind);
    }
  }
});

test('a specification start that continues a saved plan is measured with the budget the start adds', async () => {
  // A plan has one to six milestones.
  for (const milestones of [1, 6]) {
    const db = await fresh(), ids = await projectIn(db, 'specification'), spec = plan(milestones), {job} = await reviewedPlan(db, ids, spec);
    const checkpoint = {savedSpecificationCheckpoint: {sourceJobId: job, fullSpecificationHash: await contractHash(db, spec), text: JSON.stringify(spec)}};
    await stored(db, 'update work_projects set max_missions=20,token_allowance=2000000 where id=$1', [ids.project]);
    await boundaries(db, ids.project, 'specification', {...EVIDENCE, ...checkpoint});
    await within(db, async () => {
      const {mission} = await agrees(db, ids.project, 'specification', {objective: OBJECTIVE, evidence: {...EVIDENCE, ...checkpoint}});
      const {missionTokens, futureTokens, sourceHash} = mission.project_evidence.specificationBudget;
      assert.deepEqual([missionTokens, futureTokens, sourceHash], [90000, (milestones + 1) * 120000, checkpoint.savedSpecificationCheckpoint.fullSpecificationHash], 'the start continues the saved plan');
    });
  }
});

test('a coding start is refused exactly when its measurement with the commissioned package does not fit', async () => {
  for (const shape of SHAPES) {
    const db = await fresh(), ids = await commissioned(db, {shape});
    await session(db, ids.manager, [ids.command]);
    await boundaries(db, ids.project, 'development');
  }
});

test('the input limit of every agent of the mission bounds the objective, and no other agent does', async () => {
  const SIZE = 5000, workers = ['developer', 'reviewer'], single = ['reviewer'], other = ['director', 'reviewer'];
  // A Project Director that leads two workers itself starts with these two, whoever the saved team names. In a longer
  // reporting line the saved team starts. A coding start has the agents of its package.
  for (const [kind, shape, saved, members] of [['research', 'direct', other, workers], ['specification', 'direct', other, workers], ['assessment', 'direct', other, workers],
    ['research', 'hierarchy', single, single], ['assessment', 'hierarchy', single, single], ['development', 'direct', other, workers], ['development', 'hierarchy', single, workers]]) {
    const db = await fresh(), ids = kind === 'development' ? await commissioned(db, {shape}) : await projectIn(db, kind, {shape});
    await stored(db, 'update work_projects set team=$2 where id=$1', [ids.project, saved.map(name => ids.agents[name])]);
    if (kind === 'development') await session(db, ids.manager, [ids.command]);
    const start = await sized(db, ids.project, kind, {objective: SIZE}), id = `${kind} ${shape} `;
    for (const name of Object.keys(ids.agents)) if (members.includes(name)) {
      // The coding agent also receives the objective inside its prepared input, which has its own check.
      if (!(kind === 'development' && name === 'developer')) await within(db, async () => {
        await agentLimit(db, ids.agents[name], SIZE);
        const {measured, mission} = await agrees(db, ids.project, kind, start);
        assert.equal(measured.objective.limit, SIZE, id + name);
        assert.deepEqual([...new Set(mission.team.map(member => member.id))].sort(), members.map(member => ids.agents[member]).sort(), id + name);
      });
      await within(db, async () => {
        await agentLimit(db, ids.agents[name], SIZE - 1);
        const measured = await agrees(db, ids.project, kind, start, REFUSED.agent);
        assert.deepEqual([measured.objective.chars, measured.objective.limit], [SIZE, SIZE - 1], id + name);
      });
    } else await within(db, async () => {
      await agentLimit(db, ids.agents[name], 1000);
      assert.equal((await agrees(db, ids.project, kind, start)).measured.objective.limit, 12000, id + name);
    });
  }
  // With a third worker below the Project Director the saved team starts.
  const wider = await fresh(), larger = await projectIn(wider, 'research');
  await stored(wider, 'update work_projects set team=$2 where id=$1', [larger.project, [larger.agents.reviewer]]);
  await stored(wider, `insert into project_organization_nodes select (jsonb_populate_record(n,jsonb_build_object('id',gen_random_uuid(),'agent_id',$2::uuid))).* from project_organization_nodes n where n.id=$1`,
    [larger.reviewer, larger.agents.manager]);
  await agentLimit(wider, larger.agents.developer, SIZE);
  const {measured, mission} = await agrees(wider, larger.project, 'research', {objective: OBJECTIVE, evidence: EVIDENCE});
  assert.deepEqual([measured.objective.limit, mission.team.map(member => member.id)], [12000, [larger.agents.reviewer]]);
  // Without its two workers the start is refused for that reason, and its size is measured with the saved team.
  const db = await fresh(), ids = await projectIn(db, 'research');
  await stored(db, 'update work_projects set team=$2 where id=$1', [ids.project, other.map(name => ids.agents[name])]);
  for (const [node, change] of [['reviewer', "status='blocked'"], ['reviewer', 'deadline=now()'], ['reviewer', "tools='{development,analysis}'"], ['reviewer', "tools='{development}'"], ['reviewer', "tools='{}'"],
    ['developer', "status='blocked'"], ['developer', 'deadline=now()'], ['developer', "tools='{development}'"], ['root', "status='blocked'"]]) await within(db, async () => {
    await agentLimit(db, ids.agents.director, SIZE);
    assert.equal((await measure(db, ids.project, 'research', OBJECTIVE, EVIDENCE)).objective.limit, 12000);
    await rewrite(db, `update project_organization_nodes set ${change} where id=$1`, [ids[node]]);
    assert.equal((await measure(db, ids.project, 'research', OBJECTIVE, EVIDENCE)).objective.limit, SIZE, `${node} ${change}`);
    await refused(finish(db, ids.project, 'child', {kind: 'research', objective: OBJECTIVE, evidence: EVIDENCE}), /^Direct project requires its appointed capable developer and independent reviewer$/);
  });
});

test('the measurement selects the agents of a direct organization by the conditions of the start', async () => {
  // The start selects them itself, so the measurement holds a copy. Some of these conditions have no effect of their own.
  const rule = async name => {
    const body = await scalar(await fresh(), 'select pg_get_functiondef($1::regproc)', ['public.' + name]);
    const [text] = /and \(select count\(\*\) from project_organization_nodes .*? and not 'development'=any\(reviewer\.tools\);/s.exec(body.replaceAll('public.', ''));
    return text.replace(/ into (agents|roster)\s/, ' into agents ').replace(/\s+/g, ' ');
  };
  assert.equal(await rule('project_start_measure'), await rule('finish_work_project_lifecycle'));
});

test('a coding start is measured with the queued package of its milestone and approved scope, and with no other', async () => {
  const db = await fresh(), ids = await commissioned(db);
  await session(db, ids.manager, [ids.command]);
  const bound = async () => { const {packageBound, objective} = await measure(db, ids.project, 'development', OBJECTIVE, EVIDENCE); return [packageBound, objective.packageChars > 0]; };
  assert.deepEqual(await bound(), [true, true]);
  for (const change of ["status='running'", "scope_hash=repeat('0',64)", 'milestone_index=1']) await within(db, async () => {
    await rewrite(db, `update project_work_packages set ${change} where project_id=$1`, [ids.project]);
    assert.deepEqual(await bound(), [false, false], change);
  });
  await within(db, async () => {
    await rewrite(db, "update project_organization_nodes set tools='{development,analysis}' where id=$1", [ids.reviewer]);
    await agentLimit(db, ids.agents.reviewer, 9000);
    const {objective, input} = await measure(db, ids.project, 'development', OBJECTIVE, EVIDENCE);
    assert.deepEqual([objective.limit, input.limit], [9000, 16000], 'the input is limited by the agent that codes this package, not by another one that could');
  });
});

test('a proposed package is measured with the limits of its own writer, reviewer and coding agent', async () => {
  const SIZE = 5000, db = await fresh(), ids = await commissioned(db), limits = async (command, chars = 0) => {
    const measured = await measure(db, ids.project, 'development', OBJECTIVE + 'o'.repeat(chars), EVIDENCE, command);
    return {...measured, limits: [measured.objective.limit, measured.input.limit]};
  };
  const command = {...ids.command, writerId: ids.root}, fill = SIZE - (await limits(command)).objective.chars;
  for (const agent of ['director', 'reviewer', 'developer']) await within(db, async () => {
    await agentLimit(db, ids.agents[agent], SIZE - 1);
    const measured = await limits(command, fill);
    assert.deepEqual([measured.fits, measured.objective.chars, ...measured.limits], [false, SIZE, SIZE - 1, agent === 'developer' ? SIZE - 1 : 16000], agent);
  });
  await within(db, async () => {
    await agentLimit(db, ids.agents.director, SIZE);
    assert.deepEqual((await limits(ids.command)).limits, [12000, 16000], 'an agent without a part in the package has no say');
    await agentLimit(db, ids.agents.reviewer, 9000);
    assert.deepEqual((await limits({...ids.command, workerId: ids.reviewer})).limits, [9000, 9000], 'the input is limited by the agent the package names');
  });
});

// The coding assignment of the started mission, claimed as a worker claims it, and its prepared input.
async function preparedInput(db) {
  const claim = await claimAssignment(db);
  assert.equal(claim?.job.role, 'development');
  return {job: claim.job, input: await scalar(db, 'select prepare_mission_development($1,$2)', [claim.job.id, claim.job.lease])};
}

test('the prepared input of the coding agent is the measured one and is refused exactly above the agent limit', async () => {
  for (const shape of SHAPES) {
    const db = await fresh(), ids = await commissioned(db, {shape});
    await session(db, ids.manager, [ids.command]);
    const start = await sized(db, ids.project, 'development', {objective: 3000});
    const {input: {chars, limit, instructionChars, fixedChars}, objective} = await measure(db, ids.project, 'development', start.objective, start.evidence);
    const heading = ids.command.tasks.development.instruction.split('\n')[0];
    assert.equal(limit, 16000);
    assert.equal(chars, fixedChars + instructionChars + heading.length + objective.chars, 'the parts of the input are named');
    assert.deepEqual([objective.composedChars, objective.packageChars], [start.objective.length, 3000 - start.objective.length], 'and those of the objective');
    await within(db, async () => {
      await agentLimit(db, ids.agents.developer, chars);
      const {measured, mission} = await agrees(db, ids.project, 'development', start), {job, input} = await preparedInput(db);
      assert.deepEqual([measured.input.limit, input.length], [chars, chars]);
      assert.equal(input, await scalar(db, 'select project_development_input($1,$2,null)', [job.instruction, mission.objective]));
      assert.equal(await scalar(db, "select payload->>'development_input' from mission_assignments where id=$1", [job.id]), input);
    });
    await within(db, async () => {
      await agentLimit(db, ids.agents.developer, chars - 1);
      const measured = await measure(db, ids.project, 'development', start.objective, start.evidence);
      assert.deepEqual([measured.fits, measured.input.chars, measured.input.limit], [false, chars, chars - 1]);
      // The start itself is not refused for the input: the refusal would come after the coding assignment was claimed.
      assert.equal(await finish(db, ids.project, 'child', {kind: 'development', ...start}), true);
      await refused(preparedInput(db), /Coding evidence package exceeds the saved agent input limit/);
    });
  }
});

test('a coding start cites the approved milestone and leaves out the completion contract, which every other start keeps', async () => {
  const db = await fresh(), ids = await commissioned(db);
  await session(db, ids.manager, [ids.command]);
  const wp = await one(db, 'select id,contract,contract_hash from project_work_packages where project_id=$1', [ids.project]), p = await project(db, ids.project);
  assert.equal(await finish(db, ids.project, 'child', {kind: 'development', objective: OBJECTIVE, evidence: EVIDENCE}), true);
  const mission = await active(db, ids.project), binding = await scalar(db, 'select binding from project_runs where mission_id=$1', [mission.id]);
  const [composed, section] = mission.objective.split('\nDIRECTOR WORK PACKAGE (within approved milestone):\n');
  assert.equal(composed, OBJECTIVE);
  assert.deepEqual(JSON.parse(section), {...wp.contract, milestone: {index: 0, contractHash: binding.contractHash}}, 'only the milestone is cited');
  assert.equal(binding.contractHash, await contractHash(db, p.spec.milestones[0].contract));
  assert.deepEqual(binding.contract, p.spec.milestones[0].contract, 'the exact browser contract stays bound to the run');
  assert.deepEqual(wp.contract.milestone, p.spec.milestones[0], 'the stored package keeps the complete milestone');
  assert.equal(wp.contract_hash, await contractHash(db, wp.contract));
  assert.deepEqual(mission.project_evidence, EVIDENCE);
  assert.ok(p.completion_contract.stoppingCondition, 'the project keeps its completion contract');
  for (const kind of ['research', 'specification', 'assessment']) {
    const other = await projectIn(db, kind);
    assert.equal(await finish(db, other.project, 'child', {kind, objective: OBJECTIVE, evidence: EVIDENCE}), true);
    const {completion_contract: completion} = await project(db, other.project), {completionContract, specificationBudget, ...rest} = (await active(db, other.project)).project_evidence;
    assert.deepEqual(rest, EVIDENCE, kind);
    assert.deepEqual(completionContract, {version: 1, ownerAgentId: completion.ownerAgentId, scopeHash: null, stoppingCondition: completion.stoppingCondition}, kind);
    assert.equal(specificationBudget !== undefined, kind === 'specification');
  }
});

test('a later milestone is cited with its own index and contract, and a milestone without a browser contract stays complete', async () => {
  const db = await fresh(), ids = await commissioned(db, {shape: 'hierarchy', spec: plan(2)}), {spec} = await project(db, ids.project);
  const command = {...ids.command, milestoneIndex: 1}, proposed = await measure(db, ids.project, 'development', OBJECTIVE, EVIDENCE, command);
  await stored(db, 'update work_projects set milestone_index=1,verified_sha=$2 where id=$1', [ids.project, HEAD]);
  await stored(db, 'update project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  await session(db, ids.manager, [command]);
  const {measured, mission} = await agrees(db, ids.project, 'development', {objective: OBJECTIVE, evidence: EVIDENCE});
  assert.deepEqual([measured, measured.milestoneIndex], [{...proposed, pending: true}, 1], 'a package can be proposed while an earlier milestone is current');
  assert.deepEqual(JSON.parse(mission.objective.split('milestone):\n')[1]).milestone, {index: 1, contractHash: await contractHash(db, spec.milestones[1].contract)});
  for (const milestone of [undefined, null, {title: 'Stage 1'}, {title: 'Stage 1', contract: null}, {title: 'Stage 1', contract: 'text'}, {title: 'Stage 1', contract: [1]}])
    assert.equal(await scalar(db, 'select project_start_package_text($1,0)=($1::jsonb)::text', [JSON.stringify({objective: 'Build it', milestone})]), true, JSON.stringify(milestone));
});

// What a start stores, without the values that differ between two runs of the same scenario.
const stable = value => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(Z|[+-]\d\d(:?\d\d)?)/g, 'time'));

test('a start without a package stores exactly what it stored before the migration', async () => {
  const run = async template => {
    const missions = [];
    for (const [kind, evidence, saved] of [['research', EVIDENCE], ['research', undefined], ['specification', EVIDENCE], ['specification', EVIDENCE, true], ['assessment', EVIDENCE], ['assessment', null]]) {
      const db = await fresh(template), ids = await projectIn(db, kind), spec = plan(2), {job} = saved ? await reviewedPlan(db, ids, spec) : {};
      if (kind === 'assessment') await stored(db, "update work_projects set approval_hash=repeat('d',64),approved_hash=repeat('c',64) where id=$1", [ids.project]);
      const checkpoint = saved ? {savedSpecificationCheckpoint: {sourceJobId: job, fullSpecificationHash: await contractHash(db, spec), text: JSON.stringify(spec)}} : {};
      assert.equal(await finish(db, ids.project, 'child', {kind, objective: OBJECTIVE, ...(evidence === undefined ? {} : {evidence: evidence && {...evidence, ...checkpoint}})}), true);
      const {id, created_at: created, updated_at: updated, deadline, ...mission} = await active(db, ids.project);
      missions.push(mission);
    }
    return stable(missions);
  };
  const after = await run('after');
  assert.deepEqual(after, await run('before'));
  assert.deepEqual(after[4].project_evidence.completionContract.scopeHash, 'c'.repeat(64), 'an assessment names the approved scope');
});

test('a coding start stores and prepares what it did before the migration, except the two texts it no longer repeats', async () => {
  // The first line of an instruction heads the prepared input, up to 180 characters of it.
  const instruction = 'Implement the approved package within app/demo/' + ' and keep every earlier rule'.repeat(8) + '.\nKeep every rule.';
  const run = async template => {
    const db = await fresh(template), ids = await commissioned(db, {command: {instruction}});
    await session(db, ids.manager, [ids.command]);
    const wp = await one(db, 'select contract,contract_hash from project_work_packages where project_id=$1', [ids.project]);
    assert.equal(wp.contract_hash, await contractHash(db, wp.contract));
    assert.equal(await finish(db, ids.project, 'child', {kind: 'development', objective: OBJECTIVE, evidence: EVIDENCE}), true);
    const {objective, project_evidence: evidence, team, token_allowance: tokens} = await active(db, ids.project), inputs = [];
    // Without and with the result of an assignment that the coding assignment depends on.
    for (const dependencies of ['{}', '{plan}']) await within(db, async () => {
      await rewrite(db, "update mission_assignments set dependencies=$2 where role='development' and mission_id=(select active_mission_id from work_projects where id=$1)", [ids.project, dependencies]);
      inputs.push((await preparedInput(db)).input.replace(objective, 'THE OBJECTIVE'));
    });
    return {...stable({contract: wp.contract, tokens, inputs, team: team.map(member => member.config)}), objective, evidence, completion: (await project(db, ids.project)).completion_contract,
      hash: await contractHash(db, wp.contract.milestone.contract)};
  };
  const before = await run('before'), after = await run('after'), section = ({objective}) => objective.split('milestone):\n').map((text, i) => i ? stable(JSON.parse(text)) : text);
  for (const same of ['contract', 'tokens', 'inputs', 'team']) assert.deepEqual(after[same], before[same], same);
  assert.deepEqual(section(after), [section(before)[0], {...section(before)[1], milestone: {index: 0, contractHash: before.hash}}]);
  const {completionContract, ...rest} = before.evidence;
  assert.deepEqual([rest, completionContract.stoppingCondition], [after.evidence, before.completion.stoppingCondition]);
  assert.ok(after.inputs[0].endsWith('\nNone.') && after.inputs[1].includes('Server-owned approved project milestone'));
});

test('a proposed package measures as the start it leads to, before it is commissioned', async () => {
  for (const shape of SHAPES) {
    const db = await fresh(), ids = await commissioned(db, {shape}), start = {objective: OBJECTIVE, evidence: EVIDENCE};
    const proposed = await measure(db, ids.project, 'development', start.objective, start.evidence, ids.command);
    assert.deepEqual([proposed.pending, proposed.packageBound, proposed.milestoneIndex, proposed.packagePaths], [false, true, 0, ['app/demo/page.tsx']]);
    for (const kind of ['research', 'specification', 'assessment'])
      assert.deepEqual(await measure(db, ids.project, kind, OBJECTIVE, EVIDENCE, ids.command), await measure(db, ids.project, kind, OBJECTIVE, EVIDENCE), 'only a coding start has a package');
    await session(db, ids.manager, [ids.command]);
    const queued = await measure(db, ids.project, 'development', start.objective, start.evidence);
    assert.deepEqual(queued, {...proposed, pending: true}, 'the commissioned package has the proposed sizes');
    const {input} = (await agrees(db, ids.project, 'development', start), await preparedInput(db));
    assert.equal(input.length, proposed.input.chars);
    // The same package with one more character than its reviewer accepts.
    await within(db, async () => {
      await agentLimit(db, ids.agents.reviewer, proposed.objective.chars - 1);
      assert.equal((await measure(db, ids.project, 'development', start.objective, start.evidence, ids.command)).fits, false);
    });
  }
});

test('a later start is measured with the length its approved scope will have', async () => {
  const db = await fresh(), ids = await projectIn(db, 'specification'), spec = plan(2);
  const {mission} = await reviewedPlan(db, ids, spec), evidence = {approvedScopeHash: '0'.repeat(64)};
  await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  const before = await measure(db, ids.project, 'assessment', OBJECTIVE, evidence);
  const first = await measure(db, ids.project, 'development', OBJECTIVE, evidence, null, 0), second = await measure(db, ids.project, 'development', OBJECTIVE, evidence, null, 1);
  assert.deepEqual([before.pending, first.pending, first.packageBound, first.input, second.milestoneIndex],
    [false, false, false, {chars: null, limit: 16000, instructionChars: null, fixedChars: 147}, 1], 'no package is commissioned before the approval');
  assert.equal(await finish(db, ids.project, 'spec', {spec, baseline: HEAD, detail: 'The plan is ready.', capacity: fitting()}), true);
  assert.deepEqual(await measure(db, ids.project, 'development', OBJECTIVE, evidence, null, 1), second, 'the approval does not change the measurement of a plan');
  await stored(db, "update work_projects set phase='assessment',verified_sha=$2 where id=$1", [ids.project, HEAD]);
  const {measured} = await agrees(db, ids.project, 'assessment', {objective: OBJECTIVE, evidence});
  assert.equal(measured.evidence.chars, before.evidence.chars, 'the assessment starts with the size measured before the approval');
  // Without a package the smallest limit of the active agents that may receive it counts.
  const limit = async () => (await measure(db, ids.project, 'development', OBJECTIVE, evidence, null, 0)).input.limit;
  for (const [agent, counted] of [['developer', 9000], ['reviewer', 16000]]) await within(db, async () => {
    await agentLimit(db, ids.agents[agent], 9000);
    assert.equal(await limit(), counted, agent);
  });
  await within(db, async () => {
    await agentLimit(db, ids.agents.developer, 9000);
    await rewrite(db, "update project_organization_nodes set tools='{development,analysis}' where id=$1", [ids.reviewer]);
    assert.equal(await limit(), 9000, 'the smaller of two');
    await rewrite(db, "update project_organization_nodes set status='blocked' where id=$1", [ids.developer]);
    assert.equal(await limit(), 16000, 'an agent that cannot be given the work');
    await rewrite(db, "update project_organization_nodes set tools='{analysis}' where id=$1", [ids.reviewer]);
    assert.equal(await limit(), 16000, 'no agent that could be given the work');
  });
});

test('a project from before the organization is measured as it starts: with its saved team and without a package', async () => {
  const start = {objective: OBJECTIVE, evidence: EVIDENCE};
  for (const kind of ['research', 'development']) {
    const db = await fresh(), ids = kind === 'development' ? await commissioned(db) : await projectIn(db, kind);
    if (kind === 'development') await session(db, ids.manager, [ids.command]);
    await stored(db, 'update work_projects set organization_version=0,max_missions=16,team=$2 where id=$1', [ids.project, [ids.agents.director, ids.agents.reviewer, ids.agents.developer]]);
    await stored(db, "update managed_agents set config=jsonb_set(config,'{maxInputChars}','5000') where id=$1", [ids.agents.director]);
    if (kind === 'development') assert.equal((await measure(db, ids.project, kind, OBJECTIVE, EVIDENCE, ids.command)).packageBound, false);
    const {measured, mission} = await agrees(db, ids.project, kind, start);
    assert.deepEqual([measured.packageBound, measured.input.chars, measured.objective.limit, mission.team.length], [false, null, 5000, 3], kind);
  }
});

test('a measurement answers with every size, its limit and the start it belongs to', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'specification');
  const answer = {kind: 'research', milestoneIndex: 0, pending: false, packageBound: false, packagePaths: null, objective: {chars: 10, limit: 12000, composedChars: 10, packageChars: 0},
    evidence: {limit: 30000}, input: {chars: null, limit: 16000, instructionChars: null, fixedChars: 147}, fits: true};
  const {evidence: {chars, ...limits}, ...measured} = await measure(db, id, 'research', 'The brief.', {});
  assert.deepEqual({...measured, evidence: limits}, answer);
  // A start without evidence is stored with an empty one.
  for (const kind of ['research', 'specification', 'development', 'assessment'])
    assert.deepEqual(await measure(db, id, kind, 'The brief.', null), await measure(db, id, kind, 'The brief.', {}), kind);
});

test('a start that cannot be measured is refused by name and is never reported as fitting', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'research');
  for (const args of [[ '00000000-0000-4000-8000-000000000000', 'research', OBJECTIVE, {}], [id, 'management', OBJECTIVE, {}], [id, null, OBJECTIVE, {}], [id, 'research', null, {}]])
    await within(db, () => refused(measure(db, ...args), /^Start measurement unavailable$/));
});

// A Project Director whose paid commission named the reviewer as its writer, so that it was refused, and that failed
// twice, as the release stores those sessions. Returns the assignment that holds the paid command.
const REFUSED_COMMISSION = `create or replace function public.fixture_refused_commission(ids jsonb,command jsonb) returns uuid language plpgsql set search_path to 'public','pg_temp' as $fixture$
declare p work_projects; a project_organization_authority; root project_organization_nodes; manager uuid:=gen_random_uuid(); source uuid:=gen_random_uuid(); call uuid:=gen_random_uuid();
 workers uuid[]:=array[ids#>>'{agents,developer}',ids#>>'{agents,reviewer}']::uuid[]; request text:=repeat('c',64);
 refusal text:='Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"Independent technical reviewer required"}';
 blocked text:='Project management cannot achieve its objective within bounded retry authority';
 receipt jsonb:='{"id":"resp_fixture","requestId":"req_fixture","provider":"fixture","model":"manager"}';
begin
 select * into p from work_projects where id=(ids->>'project')::uuid;
 select * into root from project_organization_nodes where id=(ids->>'root')::uuid;
 -- The authority the owner gave before the approval, and the appointments of both workers.
 update project_organization_authority set created_at=(select min(created_at) from project_events where project_id=p.id and event='approve')-interval '1 minute' where project_id=p.id returning * into a;
 insert into project_events(project_id,event,created_at,data) values(p.id,'organization_financial_authority',a.created_at,jsonb_build_object('owner',a.owner_id,'objectiveHash',a.objective_hash,
  'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object('objective',p.objective,'clarifications',p.clarifications,
   'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',p.deadline,'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance))));
 update project_organization_decisions set decision=decision||(select jsonb_agg(jsonb_build_object('action','appoint','objective',n.objective,'acceptance',n.acceptance,'tools',n.tools))
  from project_organization_nodes n where n.project_id=p.id and n.kind='worker') where project_id=p.id;
 update managed_agents set config=config||jsonb_build_object('development',id=workers[1]) where id=any(workers);
 -- The two failed sessions, and the paid command with the settled calls of the last one.
 insert into agent_missions(id,objective,team,status,project_id,project_kind,project_evidence,deadline,calls,routing_calls,actual_tokens,reserved_tokens,token_allowance,detail)
  select x,'Decide the package',(select jsonb_agg(to_jsonb(g)) from managed_agents g where g.id=root.agent_id),'blocked',p.id,'management',
   jsonb_build_object('organizationNodeId',root.id,'previousMissionId',null),now()+interval '1 hour',1,1,1000,1000,60000,refusal from unnest(array[gen_random_uuid(),manager]) x;
 insert into mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,result,detail,payload)
  values(source,manager,'plan','work',root.agent_id,'Decide the package.','failed',1,
   jsonb_build_object('detail',refusal,'diagnostic',jsonb_build_object('stage','work','errorType','Error','acceptedIssue',false)),refusal,
   jsonb_build_object('organizationNodeId',root.id,'managementModelCheckpoint',jsonb_build_object('requestHash',request,'callId',call,'response',jsonb_build_object(
    'text',jsonb_build_object('commands',jsonb_build_array(command))::text,'hash',encode(sha256(convert_to(jsonb_build_object('commands',jsonb_build_array(command))::text,'UTF8')),'hex'),
    'requestHash',request,'callId',call,'status','completed','responseId',receipt->'id','requestId',receipt->'requestId','provider',receipt->'provider','model',receipt->'model','usage','{"total_tokens":900}'::jsonb))));
 insert into project_organization_assignments(assignment_id,node_id,contract_hash) values(source,root.id,encode(sha256(convert_to(project_canonical(root.acceptance),'UTF8')),'hex'));
 insert into mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status,organization_exposure_microusd,provider_receipt)
  select x.id,source,call,'fixture:manager',1000,x.tokens,'completed',10,jsonb_build_object('version','1','observedAt',now()-interval '1 minute','receipt',
   receipt||jsonb_build_object('operation',x.operation,'responseStatus','completed','usage',jsonb_build_object('total_tokens',x.tokens)))
  from (values(call,'execution',900),(gen_random_uuid(),'routing',100)) x(id,operation,tokens);
 -- A game project keeps its specialist pinned.
 insert into game_specialist_bindings(actor_id,agent_id,definition_version,config_hash)
  select p.actor_id,g.id,g.version,encode(sha256(convert_to(project_canonical(g.config),'UTF8')),'hex') from managed_agents g where g.id=root.agent_id;
 insert into project_events(project_id,event,data) values(p.id,'block',jsonb_build_object('detail',blocked));
 update work_projects set profile='game',team=team||root.agent_id,status='blocked',detail=blocked,active_mission_id=manager,lease=null,lease_until=null where id=p.id;
 return source;
end $fixture$`;

async function retainedCommission(template, spec) {
  const db = await fresh(template), ids = await commissioned(db, {spec}), {development} = ids.command.tasks;
  const paid = {...ids.command, writerId: ids.reviewer, tasks: {...ids.command.tasks,
    development: {...development, tokens: 60000, estimate: {...development.estimate, tokens: 60000}, maxAssignments: 2}}};
  await db.query(REFUSED_COMMISSION);
  const source = (await stored(db, 'select public.fixture_refused_commission($1,$2) id', [ids, paid])).rows[0].id;
  return {db, ids, proposed: await scalar(db, 'select project_org_retained_package_proposal($1,$2)', [ids.project, source])};
}

test('the corrected command of a retained paid commission names the input its coding start prepares', async () => {
  // A milestone whose browser contract alone is longer than the objective of a mission may be.
  const contract = {path: '/demo', scenarios: Array.from({length: 20}, (_, i) => ({name: `Move ${i + 1} is shown on the board`,
    steps: Array.from({length: 14}, (_, step) => ({action: 'expectVisible', selector: '#cell-' + step}))}))};
  const spec = {...plan(), game: {rules: 'Two players place marks in turn.'}, milestones: [{title: 'The game', instruction: 'Build it.', contract}], finalContract: contract};
  assert.equal((await retainedCommission('before', spec)).proposed, null, 'a package that repeats this milestone does not fit');
  const {db, ids, proposed} = await retainedCommission('after', spec);
  const chars = proposed.developmentInputChars, [corrected] = proposed.commands;
  assert.deepEqual([corrected.writerId, corrected.tasks.development.inventory[0].contextChars], [ids.developer, chars]);
  const measured = await measure(db, ids.project, 'development', proposed.developmentGoal, {}, corrected);
  assert.equal(measured.input.chars, chars, 'the proposal and the measurement count the same input');
  // The owner's resume records the proposal. The command is then replayed without a model call and commissions the package.
  await stored(db, `insert into project_events(project_id,event,data) select p.id,'resume',$2::jsonb||jsonb_build_object('recovery','deterministic-package-commissioning',
    'previous_status',p.status,'ownerId',a.owner_id,'deadline',p.deadline,'maxMissions',p.max_missions,'tokenAllowance',p.token_allowance,'maxCodingJobs',p.max_cycles)
    from work_projects p join project_organization_authority a on a.project_id=p.id where p.id=$1`, [ids.project, proposed]);
  await stored(db, "update work_projects set status='running',active_mission_id=null where id=$1", [ids.project]);
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, ids.root);
  // The replay accepts only the session evidence of its own release, which had no state of the project in it.
  await stored(db, "update agent_missions set project_evidence=project_evidence-'stateBefore' where id=$1", [asked.schedule.missionId]);
  const claim = await claimAssignment(db);
  assert.deepEqual(await scalar(db, 'select project_org_retained_package_commands($1,$2)', [claim.job.id, claim.job.lease]), proposed);
  await db.query('select project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(proposed.commands)]);
  await agrees(db, ids.project, 'development', {objective: proposed.developmentGoal, evidence: EVIDENCE});
  assert.equal((await preparedInput(db)).input.length, chars, 'the coding start prepares the proposed input');
});

// ---------------------------------------------------------------------------
// A plan is stored for approval only with a measurement that fits
// ---------------------------------------------------------------------------
test('a plan measurement is valid only when it is complete, fits and claims no higher limit', async () => {
  const db = await fresh(), valid = capacity => scalar(db, 'select project_plan_capacity_valid($1::jsonb)', [capacity === undefined ? null : JSON.stringify(capacity)]);
  const names = Object.keys(CHECKS), more = (...checks) => ({...fitting(), checks: [...fitting().checks, ...checks]});
  assert.equal(await valid(fitting()), true);
  assert.equal(await valid({...fitting(), checks: fitting().checks.map(check => ({...check, chars: check.limit}))}), true, 'every size at its limit');
  assert.equal(await valid(fitting({'development.input': [5557, 9000]})), true, 'an agent may have a lower limit');
  assert.equal(await valid(more({name: 'specification.evidence', chars: 400, limit: 30000})), true, 'another measured size');
  for (const name of names) {
    const [chars, limit] = CHECKS[name];
    assert.equal(await valid(fitting({[name]: null})), false, name + ' is missing');
    assert.equal(await valid(fitting({[name]: [limit + 1, limit]})), false, name + ' is one above its limit');
    assert.equal(await valid(fitting({[name]: [chars, limit + 1]})), false, name + ' claims a higher limit');
    assert.equal(await valid(more({name, chars, limit})), true, name + ' is measured twice');
    assert.equal(await valid(more({name, chars: limit + 1, limit})), false, name + ' is measured a second time above its limit');
    assert.equal(await valid({...more({name, chars, limit}), checks: more({name, chars, limit}).checks.filter(check => check.name !== names.find(other => other !== name))}), false, name + ' stands in for another size');
    for (const size of [[0, limit], [-1, limit], [null, limit], [String(chars), limit], [chars, null], [chars, String(limit)]])
      assert.equal(await valid(fitting({[name]: size})), false, `${name} has the size ${JSON.stringify(size)}`);
  }
  assert.equal(await valid(more({name: 'specification.evidence', chars: 30001, limit: 30000})), false, 'another size is above its limit');
  for (const fits of [false, null, 'true', 1, undefined]) assert.equal(await valid(fitting({}, {fits})), false, 'fits is ' + fits);
  for (const capacity of [undefined, null, {}, [], 'fits', 1, true, {fits: true}, {fits: true, checks: null}, {fits: true, checks: {}}, {fits: true, checks: []}, {fits: true, checks: names}])
    assert.equal(await valid(capacity), false, JSON.stringify(capacity));
});

test('a reviewed plan is stored only with a measurement that fits, and then takes its usual way to the approval', async () => {
  for (const covered of [true, false]) {
    const db = await fresh(), ids = await projectIn(db, 'specification', {covered}), spec = plan(), {mission} = await reviewedPlan(db, ids, spec);
    await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
    const store = capacity => finish(db, ids.project, 'spec', {spec, baseline: HEAD, detail: 'The plan is ready.', ...(capacity === undefined ? {} : {capacity})});
    const before = await project(db, ids.project);
    for (const capacity of [undefined, null, fitting({'development.evidence': [30001, 30000]}), fitting({'development.evidence': [30001, 40000]}),
      fitting({'assessment.evidence': null}), fitting({}, {fits: false})])
      await within(db, () => refused(store(capacity), /^Plan capacity measurement required before approval$/));
    assert.deepEqual(await project(db, ids.project), before, 'a refused plan changes nothing');
    assert.equal(await store(fitting()), true);
    const p = await project(db, ids.project), recorded = await events(db, ids.project);
    assert.deepEqual(p.spec, spec);
    assert.deepEqual(recorded.find(e => e.event === 'spec').data.capacity, fitting(), 'the measurement is recorded with the plan');
    assert.deepEqual([p.status, p.phase, p.approved_hash === p.approval_hash], covered ? ['running', 'development', true] : ['awaiting_approval', 'approval', false]);
    assert.deepEqual(recorded.map(e => e.event).sort(), covered ? ['approve', 'scope_standing_authorization_applied', 'spec'] : ['spec']);
  }
});

test('the order of the approval checks stays: an approved or unreviewed plan is refused for that', async () => {
  const db = await fresh(), ids = await projectIn(db, 'specification'), store = capacity => finish(db, ids.project, 'spec', {spec: plan(), baseline: HEAD, detail: 'Ready.', capacity});
  await within(db, () => refused(store(fitting()), /^Reviewed specification required$/));
  const {mission} = await reviewedPlan(db, ids, plan());
  await stored(db, "update work_projects set active_mission_id=$2,approved_hash=repeat('0',64) where id=$1", [ids.project, mission]);
  for (const capacity of [fitting(), null]) await within(db, () => refused(store(capacity), /^Approved specification is immutable$/));
});

// ---------------------------------------------------------------------------
// One named stop
// ---------------------------------------------------------------------------
// What the project worker records for a refusal of the database, with the part of the answer it keeps.
const coordinationError = message => 'Project coordination error: Error; Mission state operation failed: '
  + JSON.stringify({code: 'P0001', details: null, hint: null, message}).slice(0, 350);
const kindOf = (db, detail) => scalar(db, 'select project_org_named_stop_kind($1)', [detail]);

test('a start that does not fit is one named stop, before the stop of a failed job, and no other stop changes its name', async () => {
  const older = await fresh('before'), db = await fresh(), failed = phase => `The ${phase} worker failed before its result could be verified: `;
  const unavailable = 'Provider unavailable; saved work and authorization are preserved. ';
  // A writer whose saved draft lacks only room stopped for that, whatever ended its last attempt.
  for (const detail of [OVER, failed('specification') + OVER, failed('assessment') + OVER,
    failed('specification') + OVER + ' Last attempt: Model output incomplete: incomplete', unavailable + OVER + ' Last attempt: Request timed out.',
    failed('specification') + QUEUED,
    'Project coordination error: Error; Project milestone context exceeds its bounded input. Narrow the specification; original requirements have not been truncated.',
    'Project coordination error: Error; Saved project receipts exceed the pre-approved assessment envelope; preserve them for diagnosis rather than truncate rules or game evidence.',
    coordinationError('Work package exceeds bounded mission context'), coordinationError('Objective exceeds saved agent input limit'),
    coordinationError('Project evidence exceeds bounded context; narrow the acceptance package without dropping original requirements')])
    assert.equal(await kindOf(db, detail), 'start_capacity', detail);
  for (const detail of [failed('specification') + 'Provider returned an incomplete response.', failed('specification') + 'The plan says: ' + OVER,
    unavailable + 'Request timed out.', unavailable + 'The plan says: ' + OVER, QUEUED,
    coordinationError('Approved coding allowance required'), 'Project coordination failed', 'The plan says: ' + OVER, 'Start capacity unavailable',
    'Work package exceeds bounded mission context', 'Objective exceeds saved agent input limit', '',
    'Project management made no change to the specification work; the next decision waits for a change or 24 hours',
    'Final package repair unavailable within its bounded authority: ' + OVER, 'Worker window unavailable within its bounded authority: compose',
    'The same acceptance failure remains after targeted repair. No identical repair was started; saved work is retained.', 'Final verified task binding is missing; nothing ran.'])
    assert.equal(await kindOf(db, detail), await kindOf(older, detail), detail);
  assert.equal(await kindOf(db, failed('specification') + 'Provider returned an incomplete response.'), 'lifecycle_job_failed');
  assert.equal(await kindOf(db, null), null);
  // Every size refusal of a real start is named, as the project worker records it.
  const ids = await commissioned(db);
  await session(db, ids.manager, [ids.command]);
  for (const [part, size, agent] of [['objective', 12001], ['evidence', 30001], ['objective', 5000, 4999]]) {
    const start = await sized(db, ids.project, 'development', {[part]: size});
    const message = await within(db, async () => {
      if (agent) await agentLimit(db, ids.agents.reviewer, agent);
      return finish(db, ids.project, 'child', {kind: 'development', ...start}).then(() => null, error => error.message);
    });
    assert.equal(await kindOf(db, coordinationError(message)), 'start_capacity', message);
  }
});

// ---------------------------------------------------------------------------
// The way back
// ---------------------------------------------------------------------------
const NOT_THIS_STOP = 'the measurement is not for this stop', TOO_BIG = 'the start does not fit its limits';
const TRIED = 'this measurement was already tried and the start stopped again', NO_DRAFT = 'the saved draft of this stop is not available';
const answer = (db, id, evidence) => scalar(db, 'select project_standing_resume($1,$2)', [id, JSON.stringify(evidence)]);
const total = (db, id) => scalar(db, 'select count(*)::integer from project_events where project_id=$1', [id]);
const holds = async (db, id) => (await events(db, id, 'standing_project_hold')).map(e => e.data);
const seconds = async (db, instant, from = 'now()') => scalar(db, `select extract(epoch from $1::timestamptz-${from})::float8`, [instant]);
// The project stops as the project worker stops it: it blocks with the numbers, or its pass ended twice in the same error.
const stop = (db, id, detail = OVER) => finish(db, id, 'block', {detail, impediment: {kind: 'blocked', step: 'start', impediment: detail}});
const errorTwice = async (db, id, detail) => { for (let i = 0; i < 2; i++) await finish(db, id, 'error', {detail}); };
// What the server sends for a start it composes itself, for a start that only its project worker composes, and for a plan.
const composed = (phase, chars, over = {}) => ({phase, build: BUILD, objective: 'o'.repeat(chars), evidence: EVIDENCE, ...over});
const uncomposed = (phase, over = {}) => ({phase, build: BUILD, ...over});
const measuredPlan = (phase, over = {}, extra = {}) => ({phase, build: BUILD, server: fitting(over, extra)});

test('the stop asks for its measurement after five minutes, without a change to the project', async () => {
  for (const [phase, by] of [['research', 'block'], ['development', 'block'], ['assessment', 'error']]) {
    const db = await fresh(), {project: id} = await projectIn(db, phase);
    if (by === 'block') await stop(db, id); else await errorTwice(db, id, coordinationError('Project evidence exceeds bounded context; narrow the acceptance package'));
    const p = await project(db, id), stopped = (await events(db, id)).at(-1);
    assert.deepEqual([p.status, stopped.event, stopped.data.namedStop, typeof stopped.data.managementState], ['blocked', 'block', 'start_capacity', 'string']);
    const waiting = await resume(db, id);
    assert.deepEqual([waiting.waiting, waiting.kind, waiting.round], [true, 'start_capacity', 1]);
    assert.ok(Math.abs(await seconds(db, waiting.until, `'${stopped.created_at.toISOString()}'::timestamptz`) - 300) < 1, 'five minutes after the stop');
    await elapse(db, id, 5);
    const written = await total(db, id), before = await project(db, id);
    assert.deepEqual(await resume(db, id), {attest: true, kind: 'start_capacity', projectId: id, phase, milestoneIndex: 0, activeMissionId: null, round: 1});
    assert.deepEqual([await total(db, id), await project(db, id)], [written, before]);
  }
});

test('a start that does not fit is held and recorded once an hour, and starts when it fits', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'research');
  await stop(db, id);
  await elapse(db, id, 5);
  const held = await answer(db, id, composed('research', 12001));
  assert.deepEqual([held.held, held.kind, held.reason], [true, 'start_capacity', TOO_BIG]);
  const [first] = await holds(db, id), standing = await scalar(db, 'select project_standing_authorization($1)', [id]);
  assert.deepEqual([first.kind, first.key, first.reason, first.unchanged, first.blockedDetail, first.standingAuthorizationId, first.build, first.server],
    ['start_capacity', held.key, TOO_BIG, false, OVER, standing, BUILD, null]);
  assert.deepEqual([first.measured.fits, first.measured.objective], [false, {chars: 12001, limit: 12000, composedChars: 12001, packageChars: 0}], 'the sizes are recorded');
  assert.equal((await project(db, id)).status, 'blocked');
  // For an hour the stop is not measured again and nothing more is recorded.
  await elapse(db, id, 58);
  const waiting = await resume(db, id);
  assert.deepEqual([waiting.waiting, waiting.kind, waiting.reason], [true, 'start_capacity', 'This start was measured within the last hour and is held.']);
  const left = await seconds(db, waiting.until);
  assert.ok(left > 60 && left <= 120, String(left));
  await elapse(db, id, 2);
  assert.equal((await resume(db, id)).attest, true);
  assert.equal((await answer(db, id, composed('research', 12001))).key, held.key);
  for (const chars of [12002, 12002, 12001]) { await elapse(db, id, 60); assert.equal((await answer(db, id, composed('research', chars))).held, true); }
  assert.deepEqual((await holds(db, id)).map(hold => hold.unchanged), [false, true, false, true, false], 'the record says whether the measurement changed since the last one');
  await elapse(db, id, 60);
  assert.deepEqual(await answer(db, id, composed('research', 12000)), {resumed: true, projectId: id, kind: 'start_capacity', managerId: null, round: 1, standingAuthorizationId: standing});
  const [{data: retry}] = await events(db, id, 'standing_project_retry'), p = await project(db, id);
  assert.deepEqual([p.status, p.lease, p.failures, p.detail], ['running', null, 0, 'The project is being continued on the owner\'s standing authorization. Saved work and all usage records are retained.']);
  assert.deepEqual([retry.kind, retry.round, retry.blockedDetail, Object.keys(retry.evidence).sort()], ['start_capacity', 1, OVER, ['build', 'key', 'measured', 'phase']]);
  assert.deepEqual([retry.evidence.measured.fits, retry.evidence.measured.objective.chars, retry.evidence.measured.evidence.limit], [true, 12000, 30000]);
  const {objective, evidence} = composed('research', 12000);
  await agrees(db, id, 'research', {objective, evidence});
});

test('a measurement that was tried once is held, and another size or another build is tried once', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'specification');
  // Every round waits longer: five minutes, ten, twenty, forty, an hour.
  const again = async (evidence, minutes = 60) => { await stop(db, id); await elapse(db, id, minutes); return answer(db, id, evidence); };
  const reason = async evidence => { const {held, reason: text} = await again(evidence); assert.equal(held, true); return text; };
  assert.equal((await again(composed('specification', 9000), 5)).resumed, true);
  assert.equal(await reason(composed('specification', 9000)), TRIED);
  assert.equal((await answer(db, id, composed('specification', 8999))).round, 2, 'a shorter start is another measurement');
  assert.equal((await again(composed('specification', 9000, {build: NEXT_BUILD}))).round, 3, 'a new build may compose another start');
  for (const evidence of [composed('specification', 9000), composed('specification', 8999), composed('specification', 9000, {build: NEXT_BUILD})]) assert.equal(await reason(evidence), TRIED);
  // A start that only the project worker can compose has no sizes: its build stands for it.
  assert.equal((await answer(db, id, uncomposed('specification'))).round, 4);
  assert.equal(await reason(uncomposed('specification')), TRIED);
  assert.equal((await answer(db, id, uncomposed('specification', {build: NEXT_BUILD}))).round, 5);
  assert.equal(await reason(uncomposed('specification', {build: NEXT_BUILD})), TRIED);
  // A plan that the server measured.
  assert.equal((await answer(db, id, measuredPlan('specification'))).round, 6);
  assert.equal(await reason(measuredPlan('specification')), TRIED);
  assert.equal((await answer(db, id, measuredPlan('specification', {'development.evidence': [26118, 30000]}))).round, 7);
  // After a start the project is past this stop: a later one of the same size is a new one.
  await agrees(db, id, 'specification', {objective: OBJECTIVE, evidence: EVIDENCE});
  await stored(db, 'update work_projects set active_mission_id=null where id=$1', [id]);
  assert.equal((await again(composed('specification', 9000))).round, 1);
});

test('a measurement for another stop, without a build or without a clear answer holds the project and is recorded', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'specification');
  await stop(db, id);
  await elapse(db, id, 5);
  const rejected = [
    [composed('research', 10), NOT_THIS_STOP], [{...composed('specification', 10), phase: undefined}, NOT_THIS_STOP], [{...composed('specification', 10), phase: null}, NOT_THIS_STOP],
    ...[undefined, null, '', 'a'.repeat(39), 'A'.repeat(40), 7].map(build => [composed('specification', 10, {build}), NOT_THIS_STOP]),
    ...['fits', true, 1, [fitting()]].map(server => [uncomposed('specification', {server}), NOT_THIS_STOP]),
    ...[1, true, {}, ['text']].map(objective => [composed('specification', 10, {objective}), NOT_THIS_STOP]),
    ...[[], 'text', 1, true].map(evidence => [evidence, NOT_THIS_STOP]),
    ...[false, null, 'true', 1, undefined].map(fits => [measuredPlan('specification', {}, {fits}), TOO_BIG]), [uncomposed('specification', {server: {}}), TOO_BIG],
    [composed('specification', 10, {server: fitting({}, {fits: false})}), TOO_BIG], [composed('specification', 12001, {server: fitting()}), TOO_BIG],
    [composed('specification', 10, {evidence: {fill: 'e'.repeat(30000)}, server: fitting()}), TOO_BIG]];
  for (const [evidence, reason] of rejected) await within(db, async () => {
    const held = await answer(db, id, evidence), recorded = await holds(db, id);
    assert.deepEqual([held.held, held.reason, recorded.length, recorded[0]?.reason, recorded[0]?.key], [true, reason, 1, reason, held.key], JSON.stringify(evidence)?.slice(0, 200));
    assert.equal((await resume(db, id)).waiting, true, 'and is not asked again for an hour');
  });
  // Null is no measurement of that kind.
  for (const evidence of [composed('specification', 10, {server: null}), uncomposed('specification', {server: null, objective: null, evidence: null})])
    await within(db, async () => assert.equal((await answer(db, id, evidence)).resumed, true));
  // A phase without a start has no objective to measure.
  for (const phase of ['approval', 'delivery', 'browser_check']) await within(db, async () => {
    await rewrite(db, 'update work_projects set phase=$2 where id=$1', [id, phase]);
    assert.equal((await answer(db, id, composed(phase, 10))).reason, NOT_THIS_STOP);
    assert.equal((await answer(db, id, uncomposed(phase))).resumed, true);
  });
});

test('only a hold of this stop delays its next measurement', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'research');
  await stop(db, id);
  await elapse(db, id, 5);
  assert.equal((await answer(db, id, composed('research', 12001))).held, true);
  assert.equal((await resume(db, id)).waiting, true);
  await within(db, async () => {
    await rewrite(db, "update project_events set data=jsonb_set(data,'{kind}','\"window_unavailable\"') where project_id=$1 and event='standing_project_hold'", [id]);
    assert.equal((await resume(db, id)).attest, true, 'a hold of another kind');
  });
  await within(db, async () => {
    await rewrite(db, "insert into project_events(project_id,event,data,created_at) values($1,'child','{}',now()-interval '6 minutes'),($1,'child','{}',now()+interval '1 second')", [id]);
    assert.equal((await resume(db, id)).attest, true, 'a hold before the last start');
  });
});

test('without the standing authorization the stop stays with the owner', async () => {
  const db = await fresh(), {project: id} = await projectIn(db, 'research', {covered: false});
  await stop(db, id);
  await elapse(db, id, 60);
  const written = await total(db, id);
  assert.equal(await resume(db, id), null);
  assert.equal(await answer(db, id, composed('research', 10)), null);
  assert.deepEqual([(await project(db, id)).status, await total(db, id)], ['blocked', written]);
});

// The writer of a plan whose drafts do not fit, through the release's own start, contract, claims, correction and stop.
// What the mission worker commits of a draft that does not fit is written as it commits it.
const ESTIMATE = 900;
const oversized = (draft, last = '') => ({detail: OVER + last, rejectedSpecification: JSON.stringify(plan(draft)), specificationValidationFeedback: OVER,
  startCapacity: {version: 1, fits: false, checks: [{name: 'development.evidence', chars: 43370, limit: 30000, milestone: 1}]}});
const claimed = async (db, ids, count) => {
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.deepEqual([claim?.job.id, claim?.job.attempts], [ids.writer, count]);
  return claim;
};
// The next attempt of the writer. The first two go back to the queue, every later one ends its mission.
async function attempt(db, ids, count, result = oversized(count)) {
  const claim = await claimed(db, ids, count);
  if (count < 3) await db.query("update mission_assignments set status='queued',lease=null,lease_until=null,result=$2,detail=$3 where id=$1", [ids.writer, JSON.stringify({...result, detail: QUEUED}), QUEUED]);
  else await failed(db, ids, result);
  return claim;
}
// An attempt whose process ends after the claim: the next claim finds its lease expired.
async function lost(db, ids, count) {
  const claim = await claimed(db, ids, count);
  await stored(db, "update mission_assignments set lease_until=now()-interval '1 second' where id=$1", [ids.writer]);
  assert.equal(await claimAssignment(db), null);
  return claim;
}
async function failed(db, ids, result) {
  await failJob(db, ids.writer, ids.mission, result.detail, result);
  await db.query('update agent_missions set detail=$2 where id=$1', [ids.mission, result.detail]);
}
const FAILED = 'The specification worker failed before its result could be verified: ', UNAVAILABLE = 'Provider unavailable; saved work and authorization are preserved. ';
const stops = async (db, ids, text = FAILED + OVER) => {
  const stopped = await tick(db), {data} = (await events(db, ids.project, 'block')).at(-1);
  assert.equal(stopped.action, 'block');
  assert.ok(stopped.detail.startsWith(text), stopped.detail);
  return data;
};
// A specification mission whose writer has its contract, and the one rerun that its manager gives a failed job.
async function writing(db, {shape = 'direct', contractHours = 1, covered = true} = {}) {
  const ids = await projectIn(db, 'specification', {shape, covered});
  assert.equal(await finish(db, ids.project, 'child', {kind: 'specification', objective: OBJECTIVE, evidence: EVIDENCE}), true);
  const {id: mission} = await active(db, ids.project);
  const writer = await one(db, "select id,instruction from mission_assignments where mission_id=$1 and job_key='compose'", [mission]);
  const work = {...ids, mission, writer: writer.id};
  await session(db, ids.manager, [{action: 'authorize_assignment', assignmentId: writer.id, smart: {capability: 'analysis', objective: 'Write the plan',
    instruction: writer.instruction, deliverable: 'The plan', acceptance: [{criterion: 'The plan is complete', evidence: 'One cited check'}], paths: [],
    inventory: [{item: 'The saved evidence', contextChars: 2000}], parentObjective: ids.managerObjective, tokens: 60000, deadline: later(contractHours), maxAssignments: 1,
    estimate: {basis: 'declared_inventory', tokens: 20000, seconds: ESTIMATE, rationale: 'One bounded assignment.', uncertainty: 'Low.'}}}]);
  return work;
}
async function rerun(db, ids, hours = 1) {
  const {contract: {contract: agreed}} = await writerState(db, ids);
  await session(db, ids.manager, [{action: 'authorize_assignment', assignmentId: ids.writer, expectedContractHash: await contractHash(db, agreed), smart: {...agreed, deadline: later(hours)}}]);
  assert.deepEqual((await events(db, ids.project, 'worker_resource_amended')).map(e => [e.data.kind, e.data.assignmentId]), [['lifecycle-rerun-v1', ids.writer]]);
}
// Three attempts, the rerun and the stop.
async function exhaustedWriter(db, options = {}) {
  const ids = await writing(db, options);
  for (const count of [1, 2, 3]) await attempt(db, ids, count);
  await rerun(db, ids, options.contractHours);
  await attempt(db, ids, 4);
  return {...ids, stop: await stops(db, ids)};
}
const writerState = async (db, ids) => ({job: await one(db, 'select * from mission_assignments where id=$1', [ids.writer]),
  mission: await one(db, 'select * from agent_missions where id=$1', [ids.mission]), contract: await one(db, 'select * from project_worker_contracts where target_assignment=$1', [ids.writer]),
  admission: await one(db, 'select * from project_worker_admissions where assignment_id=$1', [ids.writer])});
// The project stands still for the given hours: its records and the windows of its work move into the past.
async function standStill(db, ids, hours) {
  await elapse(db, ids.project, hours * 60);
  await stored(db, "update agent_missions set deadline=deadline-$2*interval '1 hour' where project_id=$1", [ids.project, hours]);
  await stored(db, `update project_worker_contracts set deadline=deadline-$2*interval '1 hour',
    contract=jsonb_set(contract,'{deadline}',to_jsonb(deadline-$2*interval '1 hour')) where project_id=$1`, [ids.project, hours]);
}
const lineDeadline = (db, ids, hours) => stored(db, `with n as (update project_organization_nodes set deadline=now()+$2*interval '1 hour' where project_id=$1)
  update work_projects set deadline=now()+$2*interval '1 hour' where id=$1`, [ids.project, hours]);

// The management sessions of the project, and every other contract and assignment of the database.
const sessions = async (db, ids) => (await db.query("select id,status from agent_missions where project_id=$1 and project_kind='management' order by created_at,id", [ids.project])).rows;
const others = (db, ids) => scalar(db, `select jsonb_build_object('contracts',(select jsonb_agg(to_jsonb(c) order by c.id) from project_worker_contracts c where c.target_assignment is distinct from $1),
 'jobs',(select jsonb_agg(to_jsonb(j) order by j.id) from mission_assignments j where j.id<>$1))`, [ids.writer]);

test('a writer whose drafts did not fit goes on with its saved draft, whatever its size, without a measurement and without its manager', async () => {
  // After five minutes both windows are still open; after a day both have ended.
  for (const shape of SHAPES) for (const hours of [1 / 12, 26]) {
    const db = await fresh(), ids = await exhaustedWriter(db, {shape});
    assert.equal(ids.stop.namedStop, 'start_capacity');
    // The reviewer of the same mission has a contract with the same window.
    await stored(db, `insert into project_worker_contracts select (jsonb_populate_record(c,jsonb_build_object('id',gen_random_uuid(),'target_assignment',j.id))).*
      from project_worker_contracts c join mission_assignments j on j.mission_id=$2 and j.job_key='review' where c.target_assignment=$1`, [ids.writer, ids.mission]);
    await lineDeadline(db, ids, 72);
    await standStill(db, ids, hours);
    await stored(db, "update mission_assignments set available_at=now()+interval '1 hour' where id=$1", [ids.writer]);
    const before = await writerState(db, ids), managers = await sessions(db, ids), rest = await others(db, ids);
    assert.equal(managers.length, 2, 'the assignment of the plan and its one rerun');
    assert.equal(rest.contracts.filter(other => new Date(other.deadline).getTime() === before.contract.deadline.getTime()).length, 1);
    const resumed = await resume(db, ids.project);
    assert.deepEqual([resumed.resumed, resumed.kind, resumed.round], [true, 'start_capacity', 1], JSON.stringify(resumed));
    assert.deepEqual(await others(db, ids), rest, 'only the assignment with the saved draft and its contract change');
    const after = await writerState(db, ids), [{data: {evidence}}] = await events(db, ids.project, 'standing_project_retry');
    // The mission worker recognizes its saved draft by its result and its detail, and counts its attempts.
    const {status, available_at: due, updated_at: a, ...job} = after.job, {status: ended, available_at: b, updated_at: c, ...saved} = before.job;
    assert.deepEqual([status, ended, after.mission.status, after.mission.detail], ['queued', 'failed', 'running', null]);
    assert.deepEqual(job, saved, 'the draft, its findings and its attempts are kept');
    assert.ok(await seconds(db, due.toISOString()) <= 0);
    // The windows the stop used up: an hour of the contract was left at the stop, and two hours of the mission.
    const {deadline, contract: terms, ...grant} = after.contract, {deadline: closed, contract: agreed, ...granted} = before.contract;
    assert.deepEqual([grant, {...terms, deadline: null}, after.admission], [granted, {...agreed, deadline: null}, before.admission], 'only the window of the contract changes');
    assert.equal(new Date(terms.deadline).getTime(), deadline.getTime());
    for (const [window, minutes] of [[deadline, 60], [after.mission.deadline, 120]]) {
      const left = await seconds(db, window.toISOString()) / 60;
      assert.ok(left > minutes - 2 && left < minutes + 0.1, `${shape} ${hours} ${left} of ${minutes} minutes`);
    }
    assert.deepEqual(Object.keys(evidence).sort(), ['contractDeadline', 'contractId', 'previousContractDeadline', 'previousMissionDeadline', 'requeuedAssignmentId']);
    assert.deepEqual([evidence.requeuedAssignmentId, evidence.contractId], [ids.writer, before.contract.id]);
    for (const [recorded, value] of [[evidence.previousContractDeadline, closed], [evidence.contractDeadline, deadline], [evidence.previousMissionDeadline, before.mission.deadline]])
      assert.equal(new Date(recorded).getTime(), value.getTime());
    // The next pass leaves the project to its mission and the saved draft is claimed: no manager is asked.
    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.deepEqual([claim?.job.id, claim?.job.attempts, claim?.job.result], [ids.writer, 5, before.job.result], `${shape} after ${hours} hours`);
    assert.deepEqual(await sessions(db, ids), managers);
  }
});

test('the writer goes on in every round, after five, ten, twenty and forty minutes and then once an hour', async () => {
  const db = await fresh(), ids = await exhaustedWriter(db), managers = await sessions(db, ids);
  for (const [i, minutes] of [5, 10, 20, 40, 60, 60, 60].entries()) {
    const {created_at: stopped} = (await events(db, ids.project, 'block')).at(-1), waiting = await resume(db, ids.project);
    assert.deepEqual([waiting.waiting, waiting.kind, waiting.round], [true, 'start_capacity', i + 1], JSON.stringify(waiting));
    assert.ok(Math.abs(await seconds(db, waiting.until, `'${stopped.toISOString()}'::timestamptz`) - minutes * 60) < 1, `round ${i + 1} is due ${minutes} minutes after the stop`);
    await elapse(db, ids.project, minutes - 1);
    assert.equal((await resume(db, ids.project)).waiting, true);
    await elapse(db, ids.project, 1);
    assert.deepEqual([(await resume(db, ids.project)).resumed, await resume(db, ids.project)], [true, null], 'one start in each round');
    // One attempt: a draft that fits would go to its review here, and this one does not fit either.
    const claim = await attempt(db, ids, 5 + i);
    assert.equal(claim.job.result.rejectedSpecification, oversized(4 + i).rejectedSpecification, 'the writer gets its last draft back');
    await stops(db, ids);
  }
  assert.deepEqual((await events(db, ids.project, 'standing_project_retry')).map(e => e.data.round), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([await holds(db, ids.project), await sessions(db, ids)], [[], managers], 'nothing is held and no manager is asked again');
});

test('a provider that does not answer, or a worker that ends, costs the writer one round and not the way back', async () => {
  const db = await fresh(), ids = await exhaustedWriter(db), next = async (minutes, round) => {
    await elapse(db, ids.project, minutes);
    const resumed = await resume(db, ids.project);
    assert.deepEqual([resumed.resumed, resumed.kind, resumed.round], [true, 'start_capacity', round], JSON.stringify(resumed));
  };
  // The call of the round has no answer. The stop names the size first and the provider after it.
  await next(5, 1);
  const call = await reserveCall(db, await claimed(db, ids, 5), 'fixture:model', 4000);
  await failed(db, ids, {...oversized(4, ' Last attempt: Request timed out.'), providerFailure: true, diagnostic: {providerAvailability: [{provider: 'fixture', reason: 'unavailable'}]}});
  assert.equal((await stops(db, ids, UNAVAILABLE + OVER + ' Last attempt: Request timed out.')).namedStop, 'start_capacity');
  // Its call is settled later. That changes the recorded state of the project, and does not bring the next round forward.
  await settleCall(db, call, 4000, 'model');
  const waiting = await resume(db, ids.project);
  assert.deepEqual([waiting.waiting, waiting.round], [true, 2], JSON.stringify(waiting));
  await next(10, 2);
  assert.deepEqual((await writerState(db, ids)).job.result, {...oversized(4, ' Last attempt: Request timed out.'), diagnostic: {}}, 'the failure of the provider ended with its attempt');
  // The process that claimed the draft ends. The draft of the attempt before is still saved.
  await lost(db, ids, 6);
  assert.equal((await stops(db, ids)).namedStop, 'start_capacity');
  await next(20, 3);
  assert.equal((await attempt(db, ids, 7)).job.result.rejectedSpecification, oversized(4).rejectedSpecification);
});

test('a writer whose worker ended twice after its first draft goes on with that draft', async () => {
  const db = await fresh(), ids = await writing(db);
  await attempt(db, ids, 1);
  await lost(db, ids, 2);
  await rerun(db, ids);
  await lost(db, ids, 3);
  assert.equal((await stops(db, ids, FAILED + QUEUED)).namedStop, 'start_capacity');
  await elapse(db, ids.project, 5);
  assert.equal((await resume(db, ids.project)).resumed, true);
  assert.equal((await attempt(db, ids, 4)).job.result.rejectedSpecification, oversized(1).rejectedSpecification);
});

test('the windows of the saved draft cover its estimate and end with the reporting line and the project', async () => {
  // Five minutes of the contract were left at the stop: less than the assignment needs.
  for (const [end, contractMinutes, missionMinutes] of [[null, 30, 30], ['developer', 24, 30], ['manager', 24, 30], ['project', 24, 24]]) {
    const db = await fresh(), ids = await exhaustedWriter(db);
    await stored(db, `update project_worker_contracts set deadline=now()+interval '5 minutes',contract=jsonb_set(contract,'{deadline}',to_jsonb(now()+interval '5 minutes')) where target_assignment=$1`, [ids.writer]);
    await stored(db, "update agent_missions set deadline=now() where id=$1", [ids.mission]);
    await standStill(db, ids, 2);
    await lineDeadline(db, ids, 72);
    if (end) await stored(db, `update ${end === 'project' ? 'work_projects' : 'project_organization_nodes'} set deadline=now()+interval '24 minutes' where id=$1`, [ids[end]]);
    assert.equal((await resume(db, ids.project)).resumed, true);
    const {contract: {deadline, contract: terms}, mission} = await writerState(db, ids);
    for (const [window, minutes] of [[deadline, contractMinutes], [new Date(terms.deadline), contractMinutes], [mission.deadline, missionMinutes]]) {
      const left = await seconds(db, window.toISOString()) / 60;
      assert.ok(left > minutes - 1 && left < minutes + 0.1, `${end} ends first: ${left} of ${minutes} minutes`);
    }
    assert.equal((await claimAssignment(db))?.job.id, ids.writer);
  }
  // A window that is still open is not shortened by a line that ends earlier.
  const db = await fresh(), ids = await exhaustedWriter(db, {contractHours: 5});
  await elapse(db, ids.project, 5);
  await lineDeadline(db, ids, 3);
  const {contract} = await writerState(db, ids);
  assert.equal((await resume(db, ids.project)).resumed, true);
  assert.deepEqual((await writerState(db, ids)).contract, contract);
  const [{data: {evidence}}] = await events(db, ids.project, 'standing_project_retry');
  assert.deepEqual([evidence.previousContractDeadline, evidence.contractDeadline].map(Date.parse), [contract.deadline.getTime(), contract.deadline.getTime()], 'the record names the window that applies');
});

test('a writer that cannot go on holds the project with the reason, once an hour, until it can', async () => {
  const db = await fresh(), ids = await exhaustedWriter(db);
  await elapse(db, ids.project, 5);
  const held = async reason => {
    const state = await writerState(db, ids), result = await resume(db, ids.project), recorded = await holds(db, ids.project);
    assert.deepEqual([result.held, recorded.length, recorded[0]?.key, recorded[0]?.unchanged], [true, 1, result.key, false], JSON.stringify(result));
    assert.match(result.reason, reason);
    assert.equal(recorded[0].reason, result.reason);
    assert.deepEqual([await writerState(db, ids), (await project(db, ids.project)).status], [state, 'blocked']);
    assert.equal((await resume(db, ids.project)).waiting, true, 'and is not looked at again for an hour');
  };
  const missing = new RegExp('^' + NO_DRAFT + '$');
  for (const sql of ["update mission_assignments set result=result-'rejectedSpecification' where id=$1", "update mission_assignments set result=jsonb_set(result,'{rejectedSpecification}','{}') where id=$1",
    "update mission_assignments set lease=gen_random_uuid() where id=$1", "update mission_assignments set lease_until=now() where id=$1", "update mission_assignments set role='review' where id=$1",
    "update mission_assignments set status='completed' where id=$1", "update mission_assignments set status='failed' where job_key='review' and mission_id=(select mission_id from mission_assignments where id=$1)"])
    await within(db, async () => { await rewrite(db, sql, [ids.writer]); await held(missing); });
  // The reporting line or the project ends before the assignment can.
  for (const [table, where] of [['work_projects', 'id=$1'], ['project_organization_nodes', "project_id=$1 and kind='worker'"], ['project_organization_nodes', 'project_id=$1 and parent_id is null']])
    await within(db, async () => {
      const [{deadline}] = (await db.query(`select max(deadline) deadline from ${table} where ${where}`, [ids.project])).rows, ends = at => rewrite(db, `update ${table} set deadline=$2 where ${where}`, [ids.project, at]);
      await ends(new Date(Date.now() + 5 * 60e3));
      await held(/^the writer cannot go on: the compose assignment needs 900 seconds and the deadlines of its reporting line and of the project leave (299|300)$/);
      await ends(deadline);
      await rewrite(db, "update project_events set created_at=created_at-interval '1 hour' where project_id=$1", [ids.project]);
      assert.equal((await resume(db, ids.project)).resumed, true, 'the reason is gone');
    });
  // A revision that did not fit is a saved draft too.
  await within(db, async () => {
    await rewrite(db, "update mission_assignments set role='revise' where id=$1", [ids.writer]);
    assert.equal((await resume(db, ids.project)).resumed, true);
  });
  // Only a specification has a draft. The blocked mission of another phase is left as it is.
  await within(db, async () => {
    await rewrite(db, "update agent_missions set project_kind='assessment' where id=$1", [ids.mission]);
    await rewrite(db, "update work_projects set phase='assessment' where id=$1", [ids.project]);
    assert.equal((await resume(db, ids.project)).attest, true);
    assert.equal((await answer(db, ids.project, uncomposed('assessment'))).resumed, true);
    const {job, mission} = await writerState(db, ids);
    assert.deepEqual([job.status, mission.status], ['failed', 'blocked']);
  });
});

test('the older recoveries of a game plan leave a covered writer its last draft, and take every other stop as before the migration', async () => {
  const late = ' Last attempt: Request timed out.';
  for (const [name, stopped, last] of [['recover_game_specification_checkpoint', FAILED + OVER, OVER], ['recover_game_revision_timeout', UNAVAILABLE + OVER + late, OVER + late]]) {
    // The review sent the first composition back, and no revision of it fitted.
    const game = async (template, covered) => {
      const db = await fresh(template), ids = await exhaustedWriter(db, {covered});
      await stored(db, "update work_projects set profile='game',detail=$2 where id=$1", [ids.project, stopped]);
      await stored(db, "update mission_assignments set job_key='revision',role='revise',detail=$2 where id=$1", [ids.writer, last]);
      await stored(db, `insert into mission_assignments select (jsonb_populate_record(j,jsonb_build_object('id',gen_random_uuid(),'job_key','compose','role','compose',
        'status','completed','detail',null,'result',$2::jsonb))).* from mission_assignments j where j.id=$1`, [ids.writer, JSON.stringify({text: JSON.stringify(plan())})]);
      await stored(db, "update mission_assignments set status='completed',result=$2 where mission_id=$1 and job_key='review'", [ids.mission, JSON.stringify({verdict: 'changes_requested', findings: ['One rule is missing.']})]);
      return {db, ids};
    };
    const older = async ({db, ids}) => [await scalar(db, `select ${name}($1)`, [ids.project]), (await project(db, ids.project)).status];
    for (const [template, covered] of [['before', true], ['before', false], ['after', false]])
      assert.deepEqual(await older(await game(template, covered)), [true, 'running'], `${name} ${template} ${covered}`);
    const stoppedGame = await game('after', true), {db, ids} = stoppedGame, state = await writerState(db, ids);
    await within(db, async () => {
      await rewrite(db, 'update work_projects set detail=$2 where id=$1', [ids.project, FAILED + 'Invalid project plan.' + late]);
      assert.deepEqual(await older(stoppedGame), [true, 'running'], 'a stop for another reason');
    });
    assert.deepEqual([await older(stoppedGame), await writerState(db, ids)], [[false, 'blocked'], state], name);
    await elapse(db, ids.project, 5);
    assert.equal((await resume(db, ids.project)).resumed, true);
    const {job} = await writerState(db, ids);
    assert.deepEqual([job.status, job.result], ['queued', state.job.result], 'the writer goes on with its last revision');
  }
});

test('the writer of an uncovered project stops and gets its one rerun as before the migration: only the name of the stop is new', async () => {
  const story = async template => {
    const db = await fresh(template), ids = await exhaustedWriter(db, {covered: false});
    await elapse(db, ids.project, 60);
    const answers = [await resume(db, ids.project), await answer(db, ids.project, measuredPlan('specification'))], {status, detail} = await project(db, ids.project), {job, mission} = await writerState(db, ids);
    const {namedStop, managementState, ...stop} = ids.stop;
    return {namedStop, same: {answers, status, detail, job: [job.status, job.attempts, job.result], mission: mission.status, stop: Object.keys(stop).sort(),
      events: (await events(db, ids.project)).map(({event, data}) => [event, Object.keys(data ?? {}).sort()]).sort()}};
  };
  const before = await story('before'), after = await story('after');
  assert.deepEqual([before.namedStop, after.namedStop], ['lifecycle_job_failed', 'start_capacity']);
  assert.deepEqual(after.same, before.same);
  assert.deepEqual([after.same.answers, after.same.status, after.same.job[0], after.same.mission], [[null, null], 'blocked', 'failed', 'blocked']);
});

test('a provider trial asks the manager of its writer, as before the migration', async () => {
  const story = async template => {
    const db = await fresh(template), ids = await writing(db), told = [];
    for (const count of [1, 2, 3]) await attempt(db, ids, count);
    await stored(db, `insert into project_provider_execution(project_id,owner_id,objective_hash,deadline)
      select id,gen_random_uuid(),encode(sha256(convert_to(objective,'UTF8')),'hex'),deadline from work_projects where id=$1`, [ids.project]);
    while (told.at(-1)?.action !== 'block') {
      const {action, detail, schedule} = await tick(db);
      told.push({action, detail, asked: schedule?.nodeId === ids.manager});
      if (schedule?.nodeId) await failSession(db, 'The decision was refused.');
    }
    await elapse(db, ids.project, 5);
    const {kind, resumed} = await resume(db, ids.project), {job, mission} = await writerState(db, ids);
    const recorded = (await events(db, ids.project)).map(({event, data}) => [event, Object.keys(data ?? {}).sort()]).sort();
    await stored(db, 'delete from project_provider_execution where project_id=$1', [ids.project]);
    return {told, kind, resumed, job: [job.status, job.attempts, job.result], mission: mission.status, recorded};
  };
  const after = await story('after');
  assert.deepEqual(after, await story('before'));
  assert.deepEqual([after.told.filter(t => t.asked).length, after.told.at(-1).detail, after.kind, after.job[0]],
    [2, 'Project management cannot achieve its objective within bounded retry authority', 'management_retry_bound', 'failed']);
});

test('a reviewed plan that did not fit continues with its completed mission once it fits', async () => {
  const db = await fresh(), ids = await projectIn(db, 'specification'), spec = plan(), {mission} = await reviewedPlan(db, ids, spec);
  await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  await stop(db, ids.project);
  await elapse(db, ids.project, 5);
  assert.equal((await resume(db, ids.project)).activeMissionId, mission);
  assert.equal((await answer(db, ids.project, measuredPlan('specification'))).resumed, true);
  const [{data: {evidence, missionWindow}}] = await events(db, ids.project, 'standing_project_retry');
  assert.deepEqual([evidence.requeuedAssignmentId, evidence.server, missionWindow, (await active(db, ids.project)).status], [undefined, fitting(), null, 'completed']);
  assert.equal(await finish(db, ids.project, 'spec', {spec, baseline: HEAD, detail: 'The plan is ready.', capacity: fitting()}), true);
});

test('every other stop is resumed as before the migration', async () => {
  const transcript = async (template, detail, by) => {
    const db = await fresh(template), ids = await projectIn(db, 'research'), steps = [];
    await (by === 'error' ? errorTwice : stop)(db, ids.project, detail);
    for (const minutes of [0, 5, 60]) {
      await elapse(db, ids.project, minutes);
      const p = await project(db, ids.project);
      if (p.status === 'blocked') steps.push(await resume(db, ids.project));
      steps.push([p.status, p.detail, (await events(db, ids.project)).map(({event, data}) => [event, data?.kind ?? null, Object.keys(data ?? {}).sort()]).sort()]);
    }
    return JSON.parse(JSON.stringify(steps).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id').replace(/"until":"[^"]*"/g, '"until":"later"'));
  };
  for (const [detail, by, kind] of [[coordinationError('Approved coding allowance required'), 'error', 'coordination_error'], ['Project coordination failed', 'error', 'coordination_error'],
    ['No new completed artifact or external execution transition for 00:45:00 in research. Work is blocked; saved results and charges are retained.', 'block', 'no_progress'],
    ['The research worker failed before its result could be verified: Provider returned an incomplete response.', 'block', 'lifecycle_job_failed'],
    ['Final verified task binding is missing; nothing ran.', 'block', 'final_binding_missing'], ['The owner paused this work.', 'block', undefined]]) {
    const after = await transcript('after', detail, by);
    assert.deepEqual(after, await transcript('before', detail, by), detail);
    assert.equal(after[0]?.kind, kind, detail);
  }
});

// ---------------------------------------------------------------------------
// A server that does not measure yet, in the minutes between the migration and its deployment
// ---------------------------------------------------------------------------
test('a plan stored without a measurement is not approved: a covered project continues with the next server', async () => {
  for (const covered of [true, false]) {
    const db = await fresh(), ids = await projectIn(db, 'specification', {covered}), spec = plan(), {mission} = await reviewedPlan(db, ids, spec);
    await stored(db, 'update work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
    const ready = {spec, baseline: HEAD, detail: 'The plan is ready.'};
    // The project worker records the refusal of its call as the error of its pass, and the next pass ends in the same one.
    for (const pass of [1, 2]) {
      const message = await within(db, () => finish(db, ids.project, 'spec', ready).then(() => null, error => error.message));
      assert.equal(message, 'Plan capacity measurement required before approval');
      await finish(db, ids.project, 'error', {detail: coordinationError(message)});
      assert.equal((await project(db, ids.project)).status, pass === 1 ? 'running' : covered ? 'blocked' : 'failed');
    }
    const p = await project(db, ids.project);
    assert.deepEqual([p.spec, p.approval_hash, p.phase, p.active_mission_id], [null, null, 'specification', mission], 'the reviewed plan stays where it is saved');
    if (!covered) continue;
    await elapse(db, ids.project, 5);
    const resumed = await resume(db, ids.project);
    assert.deepEqual([resumed.resumed, resumed.kind], [true, 'coordination_error'], 'this is no stop for the size of a start');
    assert.equal(await finish(db, ids.project, 'spec', {...ready, capacity: fitting()}), true);
    assert.equal((await project(db, ids.project)).phase, 'development');
  }
});

test('a size refusal of a server that does not measure stops by name and is not repeated', async () => {
  const detail = coordinationError('Work package exceeds bounded mission context');
  const round = async (db, id) => { await errorTwice(db, id, detail); await elapse(db, id, 60); return resume(db, id); };
  const older = await fresh('before'), {project: repeated} = await projectIn(older, 'development');
  for (const rounds of [1, 2]) assert.deepEqual([(await round(older, repeated)).resumed, rounds], [true, rounds], 'before the migration the same start is made again and again');
  const db = await fresh(), {project: id} = await projectIn(db, 'development');
  assert.deepEqual([(await round(db, id)).attest, (await project(db, id)).status], [true, 'blocked']);
  assert.equal((await answer(db, id, composed('development', 12001))).reason, TOO_BIG);
});
