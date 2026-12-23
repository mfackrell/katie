import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, decide, claimAssignment, completeJob, failJob, one, scalar, events} from './helpers/negative-outcomes-lifecycle.mjs';

// The newest decision of a lead about its orders holds, and the orders of one decision run without a stop between them. The
// suite runs the release's own definitions with the migrations exactly as written, on a covered project and on one whose
// usage is a limit. Synthetic projects only; no real identifiers.
const dir = new URL('../supabase/migrations/', import.meta.url);
const read = file => readFileSync(new URL(file, dir), 'utf8');
const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
const defining = name => files.map(read).filter(text => text.includes('create or replace function public.' + name + '('));
const [migration] = defining('project_org_orders_continue'), before_ = defining('project_ordered_work_material');
const ledger = readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8');

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

async function scenario({changed = true, covered = true, shape = 'managed'} = {}) {
  const db = await release.fresh();
  for (const text of [ledger, defining('project_usage_metered').at(-1), ...before_, ...(changed ? [migration] : [])]) await db.query(text);
  const ids = await seed(db, {shape, covered, state: null});
  await stored(db, 'update public.project_organization_nodes set decision_needed=(id=$1) where project_id=$2 and kind<>\'worker\'', [ids.manager, ids.project]);
  return {db, ids};
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const order = (ids, name, instruction, over = {}) => ({action: 'assign', nodeId: ids[name], capability: 'analysis', smart: {objective: 'Compare the plan with the rules', deliverable: 'One comparison',
  instruction, parentObjective: ids.managerObjective, capability: 'analysis', acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}],
  inventory: [{item: 'The approved rules', contextChars: 1000}], estimate: {basis: 'declared_inventory', rationale: 'One comparison.', uncertainty: 'Low.', tokens: 2000, seconds: 600},
  paths: [], tokens: 2000, maxAssignments: 1, deadline: later(2), ...over}});
// Passes of the scheduler until somebody works: the lead's session or the claim of an order.
async function next(db, ids) {
  for (let pass = 0; pass < 6; pass++) {
    const {schedule} = await tick(db);
    if (schedule?.nodeId === ids.manager) return {asked: true};
    const claim = await claimAssignment(db);
    if (claim) { assert.equal(claim.mission.project_kind, 'organization_work', JSON.stringify(schedule)); return {claim, text: claim.job.instruction}; }
  }
  throw new Error('Nobody works');
}
const orders = async (db, ids) => (await db.query(`select w.instruction,w.status,w.mission_id is not null started,n.id=$2 reviewer from public.project_organization_work w
  join public.project_organization_nodes n on n.id=w.node_id where w.project_id=$1 order by w.created_at,public.project_org_order_position(w.id),w.instruction`, [ids.project, ids.reviewer])).rows.map(r => [r.instruction, r.status, r.started]);

test('the migration adds two functions, changes five, runs twice, opens nothing and writes nothing', async () => {
  assert.equal(defining('project_org_orders_continue').length, 1);
  assert.match(migration, /^begin;/m); assert.match(migration, /^commit;\s*$/m);
  assert.doesNotMatch(migration, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b.*;\s*$/im, 'no record and no other object is changed');
  const {db} = await scenario({changed: false});
  const definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(pg_get_functiondef(oid),proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(migration);
  const now = await definitions();
  await db.query(migration);
  assert.deepEqual(await definitions(), now, 'a second run changes nothing');
  assert.deepEqual(Object.keys(now).filter(key => !old[key]).sort(), ['project_org_next_order(uuid)', 'project_org_orders_continue(uuid)']);
  assert.deepEqual(Object.keys(old).filter(key => old[key][0] !== now[key][0]).sort(), ['project_ordered_work_material(uuid,uuid)', 'project_org_decide_hierarchy(uuid,uuid,jsonb)',
    'project_org_direct_package_evidence(uuid)', 'project_org_order_position(uuid)', 'project_org_schedule_hierarchy(uuid,uuid)']);
  assert.deepEqual(Object.keys(old).filter(key => old[key][1] !== now[key][1]), [], 'every right stays as it is');
  for (const role of ['anon', 'authenticated', 'service_role']) for (const name of ['project_org_next_order(uuid)', 'project_org_orders_continue(uuid)'])
    assert.equal(await scalar(db, "select has_function_privilege($1,'public.'||$2,'execute') p", [role, name]), false, role + ' ' + name);
  // A changed predecessor is refused, and nothing is applied.
  for (const [name, from, to] of [['project_ordered_work_material(uuid,uuid)', 'where e.decision_id=w.decision_id and', 'where e.decision_id=w.decision_id  and'], ['project_org_direct_package_evidence(uuid)', "status IN('queued','running','blocked')", "status IN('queued','blocked')"], ['project_org_schedule_hierarchy(uuid,uuid)', 'and not public.project_org_management_resting(p.id,id,previous_mid)', 'and true'], ['project_org_decide_hierarchy(uuid,uuid,jsonb)', "status in ('queued','running')) then raise exception 'Worker", "status='queued') then raise exception 'Worker"]]) {
    const other = (await scenario({changed: false})).db, text = await scalar(other, 'select pg_get_functiondef((\'public.\'||$1)::regprocedure) d', [name]);
    assert.equal(text.split(from).length, 2, name);
    await other.query(text.replace(from, to));
    await assert.rejects(other.query(migration), /Unexpected predecessor of project_or/);
    await other.query('rollback');
    assert.equal(await scalar(other, "select to_regprocedure('public.project_org_orders_continue(uuid)')::text"), null);
  }
});

test('a lead whose first order failed can decide the same work again, and the order that never started gives way', async () => {
  for (const changed of [false, true]) {
    const {db, ids} = await scenario({changed});
    assert.equal((await next(db, ids)).asked, true);
    await decide(db, [order(ids, 'developer', 'Write the corrected plan.'), order(ids, 'reviewer', 'Review the plan of the order before.'), {action: 'ready'}]);
    const written = await next(db, ids);
    assert.equal(written.text, 'Write the corrected plan.');
    await failJob(db, written.claim.job.id, written.claim.mission.id, 'Model output incomplete');
    // The failure is the lead's to decide, before the review of a text that does not exist.
    assert.equal((await next(db, ids)).asked, true);
    const again = [order(ids, 'developer', 'Write the corrected plan again.'), order(ids, 'reviewer', 'Review the plan written again.'), {action: 'ready'}];
    if (!changed) {
      await assert.rejects(decide(db, again), /Worker already has outstanding work/);
      continue;
    }
    await decide(db, again);
    assert.deepEqual(await orders(db, ids), [['Write the corrected plan.', 'blocked', true], ['Review the plan of the order before.', 'blocked', false],
      ['Write the corrected plan again.', 'queued', false], ['Review the plan written again.', 'queued', false]]);
    const [replaced, ...others] = await events(db, ids.project, 'organization_order_replaced');
    assert.equal(others.length, 0);
    const {data} = replaced, row = await one(db, 'select w.node_id,w.decision_id,w.status from public.project_organization_work w where w.id=$1', [data.workId]);
    assert.deepEqual([data.workerId, data.decisionId, row.status], [ids.reviewer, row.decision_id, 'blocked']);
    assert.notEqual(data.replacedBy, data.decisionId);
    // The new decision runs to its end.
    const plan = await next(db, ids);
    assert.equal(plan.text, 'Write the corrected plan again.');
    await completeJob(db, plan.claim, {text: 'The corrected plan.'});
    const review = await next(db, ids);
    assert.equal(review.text, 'Review the plan written again.');
    const given = await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [review.claim.job.id, review.claim.job.lease]);
    assert.deepEqual([given.results.map(r => r.result.text), given.missing], [['The corrected plan.'], []], 'the replaced order is no missing text');
    await completeJob(db, review.claim, {text: 'It is right.'});
    assert.equal((await next(db, ids)).asked, true);
  }
});

test('a waiting order runs after the work that its lead ordered again, and gets that text', async () => {
  for (const changed of [false, true]) {
    const {db, ids} = await scenario({changed});
    assert.equal((await next(db, ids)).asked, true);
    await decide(db, [order(ids, 'developer', 'Inspect the source.'), order(ids, 'reviewer', 'Review the inspection of the worker before you.')]);
    const first = await next(db, ids);
    await failJob(db, first.claim.job.id, first.claim.mission.id, 'The source could not be read');
    assert.equal((await next(db, ids)).asked, true);
    // The lead orders the failed work again and counts on the review that still waits.
    await decide(db, [order(ids, 'developer', 'Inspect the source again.'), {action: 'ready'}]);
    const second = await next(db, ids);
    assert.equal(second.text, changed ? 'Inspect the source again.' : 'Review the inspection of the worker before you.');
    if (!changed) continue;
    await completeJob(db, second.claim, {text: 'The inspection.'});
    assert.equal((await next(db, ids)).asked, true, 'the lead sees the new text first');
    await decide(db, [{action: 'ready'}]);
    const review = await next(db, ids);
    assert.equal(review.text, 'Review the inspection of the worker before you.');
    const given = await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [review.claim.job.id, review.claim.job.lease]);
    assert.deepEqual(given.results.map(r => [r.step, r.result.text]), [['Inspect the source again.', 'The inspection.']]);
    assert.deepEqual(given.missing.map(m => m.id), [first.claim.job.id], 'the failed one is still said to be missing');
    await completeJob(db, review.claim, {text: 'It is complete.'});
    assert.equal((await next(db, ids)).asked, true);
  }
});

test('the orders of one decision run one after the other, and their lead is asked when they have ended or one has failed', async () => {
  const texts = ['Write the plan.', 'Look for gaps in it.', 'Review the plan.'];
  for (const fails of [null, 1]) {
    const {db, ids} = await scenario();
    assert.equal((await next(db, ids)).asked, true);
    // One worker gets two orders; the other one's stands between them.
    await decide(db, [order(ids, 'developer', texts[0]), order(ids, 'reviewer', texts[1]), order(ids, 'developer', texts[2])]);
    for (const [i, text] of texts.entries()) {
      const {claim, text: runs} = await next(db, ids);
      assert.equal(runs, text);
      const given = await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [claim.job.id, claim.job.lease]);
      assert.deepEqual(given.results.map(r => r.step), texts.slice(0, i), 'each knows what was written before it');
      if (i !== fails) { await completeJob(db, claim, {text: 'Done: ' + text}); continue; }
      await failJob(db, claim.job.id, claim.mission.id, 'Model output incomplete');
      break;
    }
    assert.equal((await next(db, ids)).asked, true, 'asked after ' + (fails === null ? 'the last' : 'the failed') + ' order');
    if (fails === null) continue;
    // The lead leaves the rest as it is: it runs, and says what is missing. An exception of the failed work stays its lead's.
    await stored(db, "update public.project_organization_exceptions set status='resolved',resolution='Fixture' where project_id=$1", [ids.project]);
    await decide(db, [{action: 'ready'}]);
    const last = await next(db, ids);
    assert.equal(last.text, texts[2]);
    assert.deepEqual((await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [last.claim.job.id, last.claim.job.lease])).missing.length, 1);
  }
});

test('a project whose usage is a limit keeps both rules', async () => {
  const twice = await scenario({covered: false});
  assert.equal((await next(twice.db, twice.ids)).asked, true);
  await assert.rejects(decide(twice.db, [order(twice.ids, 'developer', 'First.'), order(twice.ids, 'developer', 'Second.')]), /Worker already has outstanding work/);
  const {db, ids} = await scenario({covered: false});
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [order(ids, 'developer', 'Write the plan.'), order(ids, 'reviewer', 'Review the plan.')]);
  const {claim} = await next(db, ids);
  await completeJob(db, claim, {text: 'The plan.'});
  assert.equal((await next(db, ids)).asked, true, 'asked between the orders');
  await assert.rejects(decide(db, [order(ids, 'reviewer', 'Review it closely.')]), /Worker already has outstanding work/);
  assert.deepEqual(await orders(db, ids), [['Write the plan.', 'completed', true], ['Review the plan.', 'queued', false]]);
  assert.equal((await events(db, ids.project, 'organization_order_replaced')).length, 0);
});

test('an order that runs is not replaced', async () => {
  const {db, ids} = await scenario();
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [order(ids, 'reviewer', 'Review the plan.')]);
  const {claim} = await next(db, ids);
  const lead = await one(db, 'select * from public.project_organization_nodes where id=$1', [ids.manager]);
  // Its lead is not asked while it runs; a decision that comes all the same is refused as before.
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [lead.id]);
  const {schedule} = await tick(db);
  assert.notEqual(schedule?.nodeId, lead.id);
  assert.deepEqual(await orders(db, ids), [['Review the plan.', 'running', true]]);
  await completeJob(db, claim, {text: 'Reviewed.'});
  assert.equal((await next(db, ids)).asked, true);
});

test('an order that failed or was replaced has ended and does not hold a finished project open', async () => {
  for (const covered of [true, false]) for (const changed of [false, true]) {
    const {db, ids} = await scenario({changed, covered, shape: 'direct'});
    const evidence = async () => Boolean(await scalar(db, 'select public.project_org_direct_package_evidence($1) e', [ids.project]));
    assert.equal(await evidence(), true, 'the accepted package is the evidence');
    await stored(db, `insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,status)
      values($1,$2,gen_random_uuid(),'analysis','Look at it.','blocked')`, [ids.project, ids.reviewer]);
    assert.equal(await evidence(), changed);
    for (const status of ['queued', 'running']) {
      await stored(db, 'update public.project_organization_work set status=$2 where project_id=$1', [ids.project, status]);
      assert.equal(await evidence(), false, status + ' work is waited for');
    }
    // What a failed order left open is its exception, and that one is still waited for.
    await stored(db, "update public.project_organization_work set status='blocked' where project_id=$1", [ids.project]);
    await stored(db, `insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values($1,$2,$3,'routine','The order failed.')`, [ids.project, ids.reviewer, ids.root]);
    assert.equal(await evidence(), false);
  }
});
