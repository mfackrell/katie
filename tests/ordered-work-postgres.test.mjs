import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, decide, claimAssignment, completeJob, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';

// What a lead's direct order gives its worker, and in which order the orders of one decision run. The suite runs the
// release's own definitions with the migration exactly as written. Synthetic projects only; no real identifiers.
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
const defining = name => files.filter(file => readFileSync(new URL(file, dir), 'utf8').includes('create or replace function public.' + name + '(')).at(-1);
const read = file => file ? readFileSync(new URL(file, dir), 'utf8') : '';
const migration = read(defining('project_ordered_work_material'));
const ledger = readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8');

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

async function scenario({changed = true, ...given} = {}) {
  const db = await release.fresh();
  await db.query(ledger);
  await db.query(read(defining('project_usage_metered')));
  if (changed) await db.query(migration);
  return {db, ids: await seed(db, {shape: 'managed', covered: true, state: null, ...given})};
}
const uuid = n => `${String(n).padStart(8, '0')}-0000-4000-8000-00000000abcd`;
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const order = (ids, nodeId, over = {}) => ({action: 'assign', nodeId, capability: 'analysis', smart: {objective: 'Compare the plan with the rules', deliverable: 'One comparison',
  instruction: 'Compare the plan with every approved rule.', parentObjective: ids.managerObjective, capability: 'analysis', acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}],
  inventory: [{item: 'The approved rules', contextChars: 1000}], estimate: {basis: 'declared_inventory', rationale: 'One comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 600},
  paths: [], tokens: 20000, maxAssignments: 1, deadline: later(2), ...over}});
// The lead of the workers decides; its orders are saved and none runs yet.
async function ordered(db, ids, commands) {
  await stored(db, 'update public.project_organization_nodes set decision_needed=(id=$1) where project_id=$2 and kind<>\'worker\'', [ids.manager, ids.project]);
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, ids.manager, JSON.stringify(asked));
  await decide(db, commands);
}
// Passes until the next order runs: its worker's claim.
async function running(db, ids) {
  for (let pass = 0; pass < 6; pass++) {
    // Its lead has nothing to decide in between; the pause of a lead is tested elsewhere.
    await stored(db, "update public.project_organization_nodes set decision_needed=false where project_id=$1 and kind<>'worker'", [ids.project]);
    await tick(db);
    const claim = await claimAssignment(db);
    if (claim) { assert.equal(claim.mission.project_kind, 'organization_work'); return claim; }
  }
  throw new Error('No order ran');
}
const material = (db, claim, lease = claim.job.lease) => scalar(db, 'select public.project_ordered_work_material($1,$2) m', [claim.job.id, lease]);
const worker = (db, claim) => scalar(db, 'select node_id from public.project_organization_work where mission_id=$1', [claim.mission.id]);
// A result of another mission, as its records hold it.
async function saved(db, n, {project, kind = 'specification', role = 'compose', status = 'completed', result = {text: 'Result ' + n}, agent}) {
  await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind) 
    select $1,'Earlier work',jsonb_build_array(to_jsonb(a)),'completed',60000,now()+interval '1 hour',$2,$3 from public.managed_agents a where a.id=$4`, [uuid(1000 + n), project, kind, agent]);
  await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,result,updated_at) values($1,$2,$3,$4,$5,'Earlier work',$6,$7,'2030-01-01T00:00:00Z')`,
    [uuid(n), uuid(1000 + n), 'step_' + n, role, agent, status, result === null ? null : JSON.stringify(result)]);
  return uuid(n);
}

test('the migration adds two functions, changes only the order of the orders, runs twice and opens nothing', async () => {
  assert.match(migration, /^begin;/m); assert.match(migration, /^commit;\s*$/m);
  assert.doesNotMatch(migration, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b/im, 'no record and no other object is changed');
  const {db} = await scenario({changed: false});
  const definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(pg_get_functiondef(oid),proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(migration);
  const first = await definitions();
  assert.deepEqual(Object.keys(first).filter(key => !old[key]).sort(), ['project_ordered_work_material(uuid,uuid)', 'project_org_order_position(uuid)']);
  assert.deepEqual(Object.keys(old).filter(key => old[key][0] !== first[key][0] || old[key][1] !== first[key][1]), ['project_org_schedule_hierarchy(uuid,uuid)']);
  assert.equal(first['project_org_schedule_hierarchy(uuid,uuid)'][1], old['project_org_schedule_hierarchy(uuid,uuid)'][1]);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(await scalar(db, "select has_function_privilege($1,'public.project_ordered_work_material(uuid,uuid)','execute') p", [role]), role === 'service_role', role);
    if (role !== 'service_role') assert.equal(await scalar(db, "select has_function_privilege($1,'public.project_org_order_position(uuid)','execute') p", [role]), false, role);
  }
  await db.query(migration);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');
  const other = (await scenario({changed: false})).db;
  await other.query((await scalar(other, "select pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure) d")).replace('order by created_at,id limit 1;', 'order by id limit 1;'));
  await assert.rejects(other.query(migration), /Unexpected predecessor of project_org_schedule_hierarchy/);
  await other.query('rollback');
  assert.equal(await scalar(other, "select to_regprocedure('public.project_ordered_work_material(uuid,uuid)')::text"), null);
});

test('the orders of one decision run as their lead listed them, whatever their identifiers are', async () => {
  for (const [first, second] of [['reviewer', 'developer'], ['developer', 'reviewer']]) {
    const {db, ids} = await scenario();
    await ordered(db, ids, [order(ids, ids[first]), order(ids, ids[second])]);
    // The second order gets the identifier that sorts first.
    for (const [name, id] of [[first, 'ffffffff-ffff-4fff-8fff-ffffffffffff'], [second, '00000000-0000-4000-8000-000000000000']]) {
      const old = await scalar(db, 'select id from public.project_organization_work where node_id=$1', [ids[name]]);
      await stored(db, 'update public.project_worker_contracts set work_id=$2 where work_id=$1', [old, id]);
      await stored(db, 'update public.project_organization_work set id=$2 where id=$1', [old, id]);
    }
    const one = await running(db, ids);
    assert.equal(await worker(db, one), ids[first], first);
    // The order that runs first is given nothing of the later one, and the later one the result of the earlier.
    assert.deepEqual((await material(db, one)).results, []);
    await completeJob(db, one, {text: 'The plan as written.', model: 'm'});
    const two = await running(db, ids);
    assert.equal(await worker(db, two), ids[second]);
    const given = await material(db, two);
    assert.deepEqual(given.results.map(r => [r.assignmentId, r.phase, r.role, r.result]), [[one.job.id, 'organization_work', 'work', {text: 'The plan as written.', model: 'm'}]]);
    assert.deepEqual(given.missing, []);
  }
});

test('an order carries the results it names, in its order, and says which names stand for none', async () => {
  const {db, ids} = await scenario();
  const {project} = ids, agent = ids.agents.developer, foreign = (await one(db, 'select gen_random_uuid() id')).id;
  await stored(db, `insert into public.work_projects select (jsonb_populate_record(p,jsonb_build_object('id',$2::uuid,'request_id',$2::uuid,'chat_id',$2::uuid,'active_mission_id',null))).* from public.work_projects p where id=$1`, [project, foreign]);
  await saved(db, 1, {project, agent});
  await saved(db, 2, {project, agent, role: 'review', result: {verdict: 'changes_requested', findings: ['x']}});
  await saved(db, 3, {project, agent, status: 'failed', result: {detail: 'refused'}});
  await saved(db, 4, {project: foreign, agent, result: {text: 'Another project'}});
  await saved(db, 5, {project, agent, kind: 'management', result: {text: '[{"action":"ready"}]'}});
  await ordered(db, ids, [order(ids, ids.reviewer, {
    inventory: [{item: 'The review of assignment ' + uuid(2), contextChars: 10}, {item: 'The plan (assignment ' + uuid(1).toUpperCase() + ')', contextChars: 10}, {item: uuid(3) + ' and ' + uuid(4), contextChars: 0}],
    instruction: `Compare ${uuid(1)} with ${uuid(5)}, and ${uuid(6)}; 1${uuid(7)}2 is no name.`})]);
  const claim = await running(db, ids);
  await stored(db, "update public.work_projects set clarifications='For one player.' where id=$1", [project]);
  const given = await material(db, claim);
  assert.deepEqual(given.results.map(r => [r.assignmentId, r.phase, r.step, r.role, r.result, Date.parse(r.finishedAt)]), [
    [uuid(2), 'specification', 'step_2', 'review', {verdict: 'changes_requested', findings: ['x']}, Date.parse('2030-01-01T00:00:00Z')],
    [uuid(1), 'specification', 'step_1', 'compose', {text: 'Result 1'}, Date.parse('2030-01-01T00:00:00Z')]]);
  const none = 'No work result of this project has this id.';
  assert.deepEqual(given.missing, [{id: uuid(3), reason: 'Its result is not there: the assignment is failed.'}, ...[4, 5, 6].map(n => ({id: uuid(n), reason: none}))]);
  assert.doesNotMatch(JSON.stringify(given), /Another project/);
  const record = await one(db, 'select objective,phase from public.work_projects where id=$1', [project]);
  assert.deepEqual(given.project, {...record, clarifications: 'For one player.'});
  assert.equal(given.contract.deliverable, 'One comparison');
});

test('only the worker that holds the order gets it, and only where usage is never a limit', async () => {
  const {db, ids} = await scenario();
  await ordered(db, ids, [order(ids, ids.reviewer)]);
  const claim = await running(db, ids);
  assert.equal((await material(db, claim)).contract.deliverable, 'One comparison');
  assert.equal(await material(db, claim, ids.project), null, 'another lease');
  for (const change of ["update public.mission_assignments set lease_until=now()-interval '1 second' where id=$1", "update public.mission_assignments set status='completed' where id=$1",
    "update public.agent_missions set status='stopped' where id=(select mission_id from public.mission_assignments where id=$1)", 'update public.developer_standing_authorizations set revoked_at=now() where $1::uuid is not null']) {
    await db.query('begin'); await db.query('set local session_replication_role=replica');
    await db.query(change, [claim.job.id]);
    assert.equal(await material(db, claim), null, change);
    await db.query('rollback');
  }
  // A management session holds a lease too; it is no order.
  await completeJob(db, claim, {text: 'Done'});
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  await tick(db); await tick(db);
  const lead = await claimAssignment(db);
  assert.equal(lead.mission.project_kind, 'management');
  assert.equal(await material(db, lead), null);
});
