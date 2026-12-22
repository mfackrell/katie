import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, claimAssignment, decide, elapse, resume, project, node, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// The first decision of a new project's Project Director: a plan that declares areas, and direct reports that hold them.
// A declared area counted only when a Functional Director held it, although the Director may staff it with direct workers.
// Such a Director was refused from then on and stayed the next to decide, so work it had assigned never started; the
// refusal named neither the open area nor what settles it. This suite runs the release's own definitions
// (tests/fixtures/negative-outcomes-release.sql) with and without the migration, exactly as written, through the
// worker's own calls. Synthetic projects only; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const migration = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort()
  .filter(file => readFileSync(new URL(file, migrationDir), 'utf8').includes('create or replace function public.project_org_plan_gap(')).at(-1);
const sql = migration ? readFileSync(new URL(migration, migrationDir), 'utf8') : '';
const REFUSED = 'Director must establish its purpose and justified functional organizations';
const INCOMPLETE = 'Opening incomplete, decision not saved: ';
const BOUND = 'Project management cannot achieve its objective within bounded retry authority';
const WAY_OUT = '. Send it whole again: appoint a worker or functional_director with exactly each area, or drop an area a staffed one covers, then ready.';
const UNSTAFFED = areas => INCOMPLETE + 'no direct report holds ' + areas.join(', ') + WAY_OUT;
const NOBODY = INCOMPLETE + 'nobody is appointed. Send it whole again: appoint the workers or functional_directors the project needs, then ready.';
const UNPLANNED = INCOMPLETE + 'no plan for the current objective. Send it whole again: plan, the appointments the plan needs, then ready.';

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

// A project as it is created: the Project Director alone, nothing planned, research not started.
async function opening(changed = true) {
  const db = await release.fresh();
  if (changed) await db.query(sql);
  const ids = await seed(db, {shape: 'direct', state: null});
  for (const statement of [
    'delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)',
    'delete from public.project_worker_contracts where project_id=$1', 'delete from public.project_runs where project_id=$1',
    'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)',
    'delete from public.project_work_packages where project_id=$1', 'delete from public.project_organization_decisions where project_id=$1',
    'delete from public.project_organization_plans where node_id in (select id from public.project_organization_nodes where project_id=$1)',
    'delete from public.project_organization_assignments where node_id in (select id from public.project_organization_nodes where project_id=$1)',
    'delete from public.agent_missions where project_id=$1',
    'delete from public.project_organization_nodes where project_id=$1 and parent_id is not null',
    'update public.project_organization_nodes set decision_needed=true where project_id=$1',
    `update public.work_projects set phase='research',spec=null,approval_hash=null,approved_hash=null,baseline_sha=null,verified_sha=null,preview=null,
      milestone_index=0,cycles=0,active_mission_id=null where id=$1`,
  ]) await stored(db, statement, [ids.project]);
  return {db, ids, root: await node(db, ids.root)};
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const plan = organizations => ({action: 'plan', purpose: 'Deliver the requested change', direction: 'Research, then one implementation and an independent review',
  outcomes: [{criterion: 'The requested change works', verification: 'The independent review passes'}], milestones: [{objective: 'The whole change'}], organizations});
const appoint = (name, area, tools, agent, extra = {}) => ({action: 'appoint', kind: 'worker', managementLevel: 'worker', name, area, purpose: 'Work of the ' + name,
  objective: 'Do the work of the ' + name, deliverables: ['The work of the ' + name], interfaces: [], reporting: 'Reports to the Project Director',
  acceptance: ['The work of the ' + name + ' is complete'], tokens: 500000, deadline: later(8), tools, paths: [], reuseAgentId: agent, ...extra});
const developer = (ids, area) => appoint('Developer', area, ['analysis', 'development', 'repository_review'], ids.agents.developer);
const reviewer = (ids, area) => appoint('Reviewer', area, ['analysis', 'repository_review'], ids.agents.reviewer);
const READY = {action: 'ready'};
const assign = (worker, parentObjective) => ({action: 'assign', nodeId: worker, capability: 'analysis', smart: {objective: 'Describe the current state',
  deliverable: 'One short description', instruction: 'Describe the current state from the saved objective.', parentObjective, capability: 'analysis',
  acceptance: [{criterion: 'The description is complete', evidence: 'The written description'}], inventory: [{item: 'The saved objective', contextChars: 2000}],
  estimate: {basis: 'declared_inventory', rationale: 'One bounded reading', uncertainty: 'Low', tokens: 20000, seconds: 1800}, paths: [], tokens: 40000,
  maxAssignments: 1, deadline: later(6)}});
const flagged = async (db, ids) => (await node(db, ids.root)).decision_needed;
const nodeOf = (db, ids, name) => one(db, 'select * from public.project_organization_nodes where project_id=$1 and name=$2', [ids.project, name]);

// The next session of this project's Director, as the worker's passes reach it: a refused session is closed by one pass,
// and a project that two refused sessions stopped is continued by the standing resume once its interval has passed.
async function asked(db, ids) {
  for (let pass = 0; pass < 6; pass++) {
    if ((await project(db, ids.project)).status === 'blocked') {
      await elapse(db, ids.project, 70);
      assert.equal((await resume(db, ids.project)).resumed, true);
    }
    const {schedule} = await tick(db);
    if (schedule?.nodeId) return schedule.nodeId;
  }
  throw new Error('No session was started');
}

// The reason as the server saves it: lib/missions/store.ts keeps the beginning of the body the REST layer answers with,
// and the mission worker saves that as the detail of the assignment, which the next session of the node reads.
async function savedReason(error) {
  const body = JSON.stringify({code: error.code, details: null, hint: null, message: error.message});
  const {rpc} = modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => ({rpc: async () => ({data: null, error: {message: body}})})}})('@/lib/missions/store');
  return rpc('project_org_decide').then(() => assert.fail('the call is refused'), e => e.message);
}

// lib/missions/worker.ts for a session whose decision the database refused: nothing of the batch is stored, the
// assignment keeps the reason and its session stops. Returns the reason the database gave.
async function refused(db, commands) {
  const claim = await claimAssignment(db);
  assert.equal(claim?.mission.project_kind, 'management');
  const error = await db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]).then(() => null, e => e);
  assert.ok(error, 'the decision is refused');
  const detail = await savedReason(error);
  await db.query(`update public.mission_assignments set status='failed',lease=null,lease_until=null,detail=$2,result=jsonb_build_object('detail',$2::text) where id=$1`, [claim.job.id, detail]);
  await db.query("update public.agent_missions set status='blocked',detail=$2 where id=$1", [claim.mission.id, detail]);
  return {message: error.message, detail};
}

test('the migration changes one rule and one refusal, and nothing the server may call', async () => {
  assert.ok(migration, 'the migration exists');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.deepEqual([...sql.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map(m => m[1]), ['project_org_plan_gap', 'project_org_plan_ready']);
  assert.doesNotMatch(sql, /^\s*(insert|update|delete|grant|alter|drop|create table)\b/im, 'no record, privilege or table is changed');
  const {db} = await opening(false);
  const definitions = () => scalar(db, `select jsonb_object_agg(proname,jsonb_build_array(md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text)) from pg_proc
    where pronamespace='public'::regnamespace and proname in ('project_org_plan_gap','project_org_plan_ready','project_org_decide_hierarchy')`);
  const decision = () => scalar(db, "select pg_get_functiondef('public.project_org_decide_hierarchy(uuid,uuid,jsonb)'::regprocedure)");
  const old = await definitions(), released = await decision();
  // As in production: a new function would be executable by the API roles unless the migration names each of them.
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(sql);
  assert.equal((await decision()).replace(`'${INCOMPLETE}%',public.project_org_plan_gap(n.id)`, `'${REFUSED}'`), released, 'nothing else of the decision function changes');
  const first = await definitions();
  await db.query(sql);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');
  assert.notEqual(first.project_org_decide_hierarchy[0], old.project_org_decide_hierarchy[0]);
  for (const name of ['project_org_plan_ready', 'project_org_decide_hierarchy']) assert.deepEqual(first[name].slice(1), old[name].slice(1), name + ' keeps its privileges');
  assert.deepEqual(first.project_org_plan_gap.slice(1, 3), [true, ['search_path=public, pg_temp']]);
  for (const role of ['anon', 'authenticated', 'service_role']) assert.equal(await scalar(db, "select has_function_privilege($1,'public.project_org_plan_gap(uuid)','execute')", [role]), false, role);

  // A decision function that does not carry the statement exactly once is left alone, and nothing of the migration stays.
  const statement = `raise exception '${REFUSED}';end if;`;
  assert.equal(released.split(statement).length, 2);
  for (const changed of ["raise exception 'Another text';end if;", statement + 'if false then ' + statement]) {
    const other = (await opening(false)).db;
    await other.query(released.replace(statement, () => changed));
    await assert.rejects(other.query(sql), /Unexpected opening check in project_org_decide_hierarchy/);
    await other.query('rollback');
    assert.equal(await scalar(other, "select to_regprocedure('public.project_org_plan_gap(uuid)') is null"), true);
  }
});

test('a Director that staffs its declared areas with direct workers completes its opening in one decision', async () => {
  const {db, ids} = await opening();
  assert.equal((await tick(db)).schedule.nodeId, ids.root);
  await decide(db, [plan(['delivery', 'independent_qa']), developer(ids, 'delivery'), reviewer(ids, 'independent_qa'), READY]);
  assert.equal(await flagged(db, ids), false, 'the Director is not asked again');
  assert.deepEqual(await tick(db), {claimed: true, schedule: null, action: 'lifecycle'}, 'the project goes on to its research');

  // Without the change the same decision is refused, and the Director stays the next to decide.
  const before = await opening(false);
  await tick(before.db);
  const {message} = await refused(before.db, [plan(['delivery', 'independent_qa']), developer(before.ids, 'delivery'), reviewer(before.ids, 'independent_qa'), READY]);
  assert.equal(message, REFUSED);
  assert.equal(await flagged(before.db, before.ids), true);
});

test('work assigned before the Director finished its opening starts, also in a project that had stopped', async () => {
  const {db, ids, root} = await opening(false);
  await tick(db);
  await decide(db, [plan(['delivery', 'independent_qa'])]);
  await tick(db);
  await decide(db, [developer(ids, 'delivery'), reviewer(ids, 'independent_qa')]);
  await tick(db);
  const worker = await nodeOf(db, ids, 'Reviewer');
  await decide(db, [assign(worker.id, root.objective)]);
  const queued = () => one(db, 'select status,mission_id,node_id from public.project_organization_work where project_id=$1', [ids.project]);
  assert.deepEqual(await queued(), {status: 'queued', mission_id: null, node_id: worker.id});
  // Today: the Director stays the next to decide, is refused twice and the project stops; the work never starts.
  for (let session = 0; session < 2; session++) {
    assert.equal((await tick(db)).schedule.nodeId, ids.root);
    assert.equal((await refused(db, [READY])).message, REFUSED);
    await tick(db);
  }
  assert.equal((await project(db, ids.project)).detail, BOUND);
  assert.equal((await queued()).status, 'queued');

  // With the change nothing of the project is edited: the standing resume asks the Director once more, and the work starts.
  await db.query(sql);
  assert.equal(await asked(db, ids), ids.root);
  await decide(db, [READY]);
  assert.equal(await flagged(db, ids), false);
  assert.equal((await tick(db)).schedule.nodeId, worker.id, 'the assigned work is dispatched to its worker');
  assert.equal((await queued()).status, 'running');
});

test('the refusal names the open areas and what settles them, and the next decision is accepted', async () => {
  const {db, ids} = await opening();
  await asked(db, ids);
  assert.equal((await refused(db, [READY])).message, UNPLANNED);
  await asked(db, ids);
  await decide(db, [plan(['independent-qa', 'intake-delivery'])]);
  assert.equal(await flagged(db, ids), true, 'a plan alone is not a complete opening');
  await asked(db, ids);
  const none = await refused(db, [READY]);
  assert.equal(none.message, UNSTAFFED(['independent-qa', 'intake-delivery']));
  assert.ok(none.detail.includes(WAY_OUT + '"}'), 'the saved reason keeps the way out');
  await asked(db, ids);
  assert.equal((await refused(db, [developer(ids, 'intake-delivery'), READY])).message, UNSTAFFED(['independent-qa']));
  assert.equal(await nodeOf(db, ids, 'Developer'), undefined, 'a refused decision stores nothing');
  await asked(db, ids);
  await decide(db, [developer(ids, 'intake-delivery'), reviewer(ids, 'independent-qa'), READY]);
  assert.equal(await flagged(db, ids), false);

  // The other way out: a new plan. One that declares no area still needs somebody appointed, or no phase has a worker.
  const second = await opening();
  await asked(second.db, second.ids);
  await decide(second.db, [plan(['independent-qa', 'intake-delivery'])]);
  await asked(second.db, second.ids);
  assert.equal((await refused(second.db, [plan([]), READY])).message, NOBODY);
  await asked(second.db, second.ids);
  await decide(second.db, [plan([]), developer(second.ids, 'delivery'), reviewer(second.ids, 'independent_qa'), READY]);
  assert.equal(await flagged(second.db, second.ids), false);
  // Open areas are listed by whole names while they fit and counted beyond that: a long list or a long name never cuts
  // off the way out in the saved reason.
  const third = await opening();
  await asked(third.db, third.ids);
  await decide(third.db, [plan(Array.from({length: 12}, (_, i) => 'a-rather-long-area-name-' + i))]);
  await asked(third.db, third.ids);
  const many = await refused(third.db, [READY]);
  assert.equal(many.message, UNSTAFFED(['a-rather-long-area-name-0', 'a-rather-long-area-name-1 and 10 more']));
  assert.ok(many.detail.includes(WAY_OUT + '"}'));
  await asked(third.db, third.ids);
  await decide(third.db, [plan(['n'.repeat(500), 'z'])]);
  await asked(third.db, third.ids);
  const long = await refused(third.db, [READY]);
  assert.equal(long.message, UNSTAFFED(['n'.repeat(59) + '... and 1 more']));
  assert.ok(long.detail.includes(WAY_OUT + '"}'));
});

test('an area counts only through a direct report of this Director, and only for the current objective', async () => {
  const gap = (db, id) => scalar(db, 'select public.project_org_plan_gap($1)', [id]);
  const ready = (db, id) => scalar(db, 'select public.project_org_plan_ready($1)', [id]);
  const {db, ids} = await opening();
  assert.equal(await ready(db, ids.root), false);
  assert.equal(await ready(db, '00000000-0000-4000-8000-000000000000'), false, 'an unknown node is not ready');
  await asked(db, ids);
  await decide(db, [plan(['delivery', 'independent_qa'])]);
  // An appointed Functional Director as the release stores it; creating its new agent is outside this fixture.
  await stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
    values($1,$2,$3,'manager','delivery','Delivery Director','Deliver','["Delivered"]',array['manage','analysis','development'],1000000,now()+interval '8 hours',1,true,'functional_director')`,
  [ids.project, ids.root, ids.agents.manager]);
  assert.match(await gap(db, ids.root), /^no direct report holds independent_qa\. /, 'a Functional Director holds an area as before');
  // The same area below the Functional Director, or in another project, is not the Director's own staffing.
  const manager = await nodeOf(db, ids, 'Delivery Director');
  await stored(db, `insert into public.project_organization_nodes(project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,management_level)
    values($1,$2,$3,'worker','independent_qa','Reviewer','Review','["Reviewed"]',array['analysis'],1000,now()+interval '1 hour',2,false,'worker')`, [ids.project, manager.id, ids.agents.reviewer]);
  const elsewhere = await seed(db, {shape: 'direct', state: null});
  assert.equal((await node(db, elsewhere.reviewer)).area, 'independent_qa');
  assert.equal(await ready(db, ids.root), false);
  assert.equal(await ready(db, elsewhere.root), true, 'a plan without declared areas stays ready');
  await stored(db, 'update public.project_organization_nodes set parent_id=$2,depth=1 where project_id=$1 and name=$3', [ids.project, ids.root, 'Reviewer']);
  assert.equal(await gap(db, ids.root), null);
  await stored(db, "update public.project_organization_nodes set area='independent_qa_2' where project_id=$1 and name='Reviewer'", [ids.project]);
  assert.match(await gap(db, ids.root), /^no direct report holds independent_qa\. /, 'only exactly that area counts');
  await stored(db, "update public.project_organization_nodes set area='independent_qa',status='accepted',deadline=now()-interval '1 hour' where project_id=$1 and name='Reviewer'", [ids.project]);
  assert.equal(await gap(db, ids.root), null, 'an accepted report still holds its area, also after its deadline');
  // A plan row that names nothing is not staffed by anyone.
  await stored(db, "update public.project_organization_plans set organizations='[null]' where node_id=$1", [ids.root]);
  assert.match(await gap(db, ids.root), /^no direct report holds \(unnamed\)\. /);
  // An objective that changed since needs a new plan.
  await stored(db, "update public.work_projects set clarifications='A later clarification' where id=$1", [ids.project]);
  assert.match(await gap(db, ids.root), /^no plan for the current objective\. /);
});

test('the Director is told how its opening is accepted before it decides', () => {
  const {MANAGEMENT_INSTRUCTION, assertManagementCommands} = modules()('@/lib/projects/organization');
  assert.match(MANAGEMENT_INSTRUCTION, /appoint them all the same\. Declare only areas you staff: the Project Director's ready is refused while nobody is appointed and until a direct report, a worker or a Functional Director, holds exactly each declared area\./);
  assert.match(MANAGEMENT_INSTRUCTION, /If directWorkerIds is empty, do NOT issue assign, authorize_assignment or commission_package; first appoint the workers you need, unless a direct manager of yours staffs that work\./);
  assert.match(MANAGEMENT_INSTRUCTION, /Missing workers alone are no reason for an exception: raise one only when your own tools, tokens or deadline do not cover the appointment\./);
  assert.match(MANAGEMENT_INSTRUCTION, /The Project Director appoints only kind worker with managementLevel worker, or kind manager with managementLevel functional_director\./);
  assert.match(MANAGEMENT_INSTRUCTION, /Assigned work carries this contract and starts by itself once the Project Director's opening is complete; it needs no authorize_assignment\./);
  assert.match(MANAGEMENT_INSTRUCTION, /A rejected decision stored none of its commands, not even the correct ones: send the whole corrected decision again\./);
  const director = {id: 'd', kind: 'project_director', management_level: 'project_director'};
  assertManagementCommands(director, [], [{action: 'appoint', kind: 'worker', managementLevel: 'worker'}, {action: 'appoint', kind: 'manager', managementLevel: 'functional_director'}]);
  assert.throws(() => assertManagementCommands(director, [], [{action: 'appoint', kind: 'manager', managementLevel: 'manager'}]), /Project Director appoints direct workers or Functional Directors/);
});
