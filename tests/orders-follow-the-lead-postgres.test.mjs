import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {startRelease, seed, stored, tick, decide, claimAssignment, completeJob, failJob, one, scalar, events} from './helpers/negative-outcomes-lifecycle.mjs';

// The newest decision of a lead about its orders holds, and the orders of one decision run without a stop between them. The
// suite runs the release's own definitions with the migrations exactly as written, on a covered project and on one whose
// usage is a limit. Synthetic projects only; no real identifiers.
const dir = new URL('../supabase/migrations/', import.meta.url);
const read = file => readFileSync(new URL(file, dir), 'utf8');
const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
const defining = name => files.map(read).filter(text => text.includes('create or replace function public.' + name + '('));
const [migration] = defining('project_org_orders_continue'), before_ = defining('project_ordered_work_material');
// Later migrations that correct it in place.
const corrected = files.map(read).filter(text => text.includes("'public.project_org_orders_continue(uuid)'::regprocedure"));
const ledger = readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8');

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

async function scenario({changed = true, covered = true, shape = 'managed'} = {}) {
  const db = await release.fresh();
  for (const text of [ledger, ...defining('project_org_management_resting'), ...before_, ...(changed ? [migration, ...corrected] : [])]) await db.query(text);
  const ids = await seed(db, {shape, covered, state: null});
  await flagLead(db, ids);
  return {db, ids};
}
// Only this lead has something to decide.
const flagLead = (db, ids) => stored(db, "update public.project_organization_nodes set decision_needed=(id=$1) where project_id=$2 and kind<>'worker'", [ids.manager, ids.project]);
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

// The lead rests, and none of its orders runs meanwhile.
async function rests(db) {
  await tick(db);
  assert.match((await tick(db)).schedule.detail, /asked again after a growing interval/);
  assert.equal(await claimAssignment(db), null);
}
async function sixMinutesPass(db) {
  for (const table of ['agent_missions', 'project_organization_work', 'project_organization_decisions', 'project_organization_exceptions', 'project_events'])
    await stored(db, `update public.${table} set created_at=created_at-interval '6 minutes'` + (table === 'agent_missions' ? ",updated_at=updated_at-interval '6 minutes'" : ''));
}
// The owner's words as control_work_project saves them. Words that change the objective also stop the active mission, at the same moment.
const says = (db, ids, event, text) => stored(db, `with p as (select id,active_mission_id from public.work_projects where id=$1),
  said as (insert into public.project_events(project_id,event,data) select id,$2,$3 from p),
  jobs as (update public.mission_assignments j set status='stopped',lease=null,lease_until=null from p where $2='amend' and j.mission_id=p.active_mission_id and j.status in ('queued','running')),
  stopped as (update public.agent_missions m set status='stopped',updated_at=now() from p where $2='amend' and m.id=p.active_mission_id)
  update public.work_projects set active_mission_id=null,lease=null,lease_until=null,status='running' where $2='amend' and id=$1`, [ids.project, event, {text}]);

const definitionsOf = db => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(pg_get_functiondef(oid),proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);

test('the migration adds two functions, changes six, runs twice, opens nothing and writes nothing', async () => {
  assert.equal(defining('project_org_orders_continue').length, 1);
  assert.match(migration, /^begin;/m); assert.match(migration, /^commit;\s*$/m);
  assert.doesNotMatch(migration, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b.*;\s*$/im, 'no record and no other object is changed');
  const {db} = await scenario({changed: false});
  const definitions = () => definitionsOf(db), old = await definitions();
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(migration);
  const now = await definitions();
  await db.query(migration);
  assert.deepEqual(await definitions(), now, 'a second run changes nothing');
  assert.deepEqual(Object.keys(now).filter(key => !old[key]).sort(), ['project_org_next_order(uuid)', 'project_org_orders_continue(uuid)']);
  assert.deepEqual(Object.keys(old).filter(key => old[key][0] !== now[key][0]).sort(), ['project_ordered_work_material(uuid,uuid)', 'project_org_decide_hierarchy(uuid,uuid,jsonb)',
    'project_org_direct_package_evidence(uuid)', 'project_org_management_resting(uuid,uuid,uuid)', 'project_org_order_position(uuid)', 'project_org_schedule_hierarchy(uuid,uuid)']);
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

test('its correction changes three functions, runs twice, opens nothing and writes nothing', async () => {
  const [correction, ...more] = corrected;
  assert.equal(more.length, 0);
  assert.match(correction, /^begin;/m); assert.match(correction, /^commit;\s*$/m);
  assert.doesNotMatch(correction, /^\s*(insert|update|delete|alter|drop|truncate|grant|create table)\b.*;\s*$/im);
  const {db} = await scenario({changed: false});
  await db.query(migration);
  const old = await definitionsOf(db);
  await db.query(correction);
  const now = await definitionsOf(db);
  await db.query(correction);
  assert.deepEqual(await definitionsOf(db), now, 'a second run changes nothing');
  assert.deepEqual(Object.keys(now).filter(key => old[key]?.[0] !== now[key][0]).sort(), ['project_org_management_resting(uuid,uuid,uuid)', 'project_org_next_order(uuid)', 'project_org_orders_continue(uuid)']);
  assert.deepEqual(Object.keys(now).filter(key => old[key]?.[1] !== now[key][1]), [], 'every right stays as it is');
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
    // An order of another lead that failed later is not its matter.
    await stored(db, `insert into public.project_organization_work(project_id,node_id,decision_id,mission_id,capability,instruction,status)
      values($1,$2,gen_random_uuid(),gen_random_uuid(),'analysis','Work for the Director.','blocked')`, [ids.project, ids.manager]);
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

test('what waits behind a failed order waits for its lead, also while the lead rests after a second failure', async () => {
  for (const rejects of [false, true]) {
    const {db, ids} = await scenario();
    await next(db, ids);
    for (const round of [1, 2]) {
      const rejection = {action: 'reject', nodeId: ids.developer, findings: 'The text of round ' + round + ' is missing.'};
      await decide(db, [...(rejects ? [rejection] : []), order(ids, 'developer', 'Write ' + round + '.'), order(ids, 'reviewer', 'Review ' + round + '.'), {action: 'ready'}]);
      const {claim, text} = await next(db, ids);
      assert.equal(text, 'Write ' + round + '.');
      await failJob(db, claim.job.id, claim.mission.id, 'Model output incomplete');
      if (round === 1) assert.equal((await next(db, ids)).asked, true);
    }
    // The second failure in a row: the lead is asked after a pause, and until then no review runs without its text.
    await rests(db);
    await sixMinutesPass(db);
    assert.equal((await next(db, ids)).asked, true);
    assert.deepEqual((await orders(db, ids)).at(-1), ['Review 2.', 'queued', false]);
  }
});

test('a replaced order is no failure, and an order gets no older result that it does not name', async () => {
  const {db, ids} = await scenario();
  await next(db, ids);
  await decide(db, [order(ids, 'developer', 'Write.'), order(ids, 'reviewer', 'Review.'), order(ids, 'developer', 'Sum up.')]);
  // Before the first of them runs, the lead decides about something else and orders another review.
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [order(ids, 'reviewer', 'Review the rules.')]);
  const review = await next(db, ids);
  assert.equal(review.text, 'Review the rules.');
  await completeJob(db, review.claim, {text: 'Reviewed.'});
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [{action: 'ready'}]);
  for (const text of ['Write.', 'Sum up.']) {
    const {claim, text: runs} = await next(db, ids);
    assert.equal(runs, text, 'the replaced review does not stop the rest of its decision');
    await completeJob(db, claim, {text: 'Done.'});
  }
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [order(ids, 'reviewer', 'Look the rules up.')]);
  const {claim} = await next(db, ids);
  assert.deepEqual((await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [claim.job.id, claim.job.lease])).results, []);
});

test('an order left from an earlier decision waits for its lead when a newer one failed, and gets what the newer ones completed', async () => {
  const {db, ids} = await scenario();
  await next(db, ids);
  await decide(db, [order(ids, 'developer', 'Write.'), order(ids, 'reviewer', 'Review.')]);
  await completeJob(db, (await next(db, ids)).claim, {text: 'Done.'});
  // Before the review runs, the owner speaks and the lead orders more texts. The first is completed, the others fail.
  await says(db, ids, 'note', 'Name the sources.');
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, [order(ids, 'developer', 'Name the sources.'), order(ids, 'developer', 'Sum up.')]);
  await completeJob(db, (await next(db, ids)).claim, {text: 'Done.'});
  const fails = async text => {
    const {claim, text: runs} = await next(db, ids);
    assert.equal(runs, text);
    await failJob(db, claim.job.id, claim.mission.id, 'Model output incomplete');
  };
  await fails('Sum up.');
  assert.equal((await next(db, ids)).asked, true, 'its lead decides about the failure before the old review runs');
  await decide(db, [order(ids, 'developer', 'Sum up again.')]);
  await fails('Sum up again.');
  await rests(db);
  await sixMinutesPass(db);
  assert.equal((await next(db, ids)).asked, true);
  await stored(db, "update public.project_organization_exceptions set status='resolved',resolution='Fixture' where project_id=$1", [ids.project]);
  await decide(db, [{action: 'ready'}]);
  const {claim, text} = await next(db, ids);
  assert.equal(text, 'Review.');
  const given = await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [claim.job.id, claim.job.lease]);
  assert.deepEqual([given.results.map(r => r.step), given.missing], [['Write.', 'Name the sources.'], []], 'first its own decision; a newer order that failed was never promised to it');
});

test('an order whose worker waits for another part of the work does not hold the others up', async () => {
  const {db, ids} = await scenario();
  await next(db, ids);
  await decide(db, [order(ids, 'reviewer', 'Review.'), order(ids, 'developer', 'Write.')]);
  await stored(db, 'insert into public.project_organization_dependencies(project_id,node_id,depends_on) values($1,$2,$3)', [ids.project, ids.reviewer, ids.developer]);
  assert.equal((await next(db, ids)).text, 'Write.');
});

test('what the owner says comes before the next order of a decision', async () => {
  const {db, ids} = await scenario();
  assert.equal((await next(db, ids)).asked, true);
  await decide(db, ['One.', 'Two.', 'Three.'].map((text, i) => order(ids, i % 2 ? 'reviewer' : 'developer', text)));
  const first = await next(db, ids);
  assert.equal(first.text, 'One.');
  await completeJob(db, first.claim, {text: 'Done.'});
  await says(db, ids, 'note', 'The board must stay small.');
  assert.equal((await next(db, ids)).asked, true, 'the lead hears it before another order runs');
  await decide(db, [{action: 'ready'}]);
  for (const text of ['Two.', 'Three.']) {
    const {claim, text: runs} = await next(db, ids);
    assert.equal(runs, text, 'heard once, the rest of the decision runs without another question');
    await completeJob(db, claim, {text: 'Done.'});
  }
});

test('an order that the owner stopped has ended, and its worker takes the next one', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered});
    await next(db, ids);
    await decide(db, [order(ids, 'developer', 'Plan it.')]);
    assert.equal((await next(db, ids)).text, 'Plan it.');
    await says(db, ids, 'amend', 'Use a darker board.');
    assert.deepEqual(await orders(db, ids), [['Plan it.', 'running', true]], 'its mission is stopped, its row is not');
    await flagLead(db, ids);
    assert.equal((await next(db, ids)).asked, true);
    assert.deepEqual(await orders(db, ids), [['Plan it.', covered ? 'blocked' : 'running', true]]);
    if (!covered) { await assert.rejects(decide(db, [order(ids, 'developer', 'Plan the darker one.')]), /Worker already has outstanding work/); continue; }
    await decide(db, [order(ids, 'developer', 'Plan the darker one.')]);
    assert.equal((await next(db, ids)).text, 'Plan the darker one.');
  }
});

test('what the owner says while an order runs reaches a lead that would rest, once', async () => {
  // A note leaves the order running, and it fails later. Words that change the objective stop the order themselves.
  for (const action of ['note', 'amend']) {
    const {db, ids} = await scenario();
    for (const round of [1, 2, 3]) {
      assert.equal((await next(db, ids)).asked, true, action + ' ' + round);
      await decide(db, [order(ids, 'developer', 'Write ' + round + '.')]);
      const {claim} = await next(db, ids);
      if (round === 2) await says(db, ids, action, 'Use a darker board.');
      if (round === 2 && action === 'amend') { await flagLead(db, ids); continue; }
      await failJob(db, claim.job.id, claim.mission.id, 'Model output incomplete');
      await stored(db, 'update public.agent_missions set updated_at=clock_timestamp() where id=$1', [claim.mission.id]);
    }
    // The lead has heard the owner: the next failure is followed by a pause again.
    await rests(db);
  }
});

test('the lead whose order waits longest has the turn, also while another lead gives new ones', async () => {
  const {db, ids} = await scenario();
  // A second lead with a worker of its own.
  const other = {};
  for (const [key, kind, parent, depth, level, tools] of [['manager', 'manager', ids.root, 1, 'functional_director', ['manage', 'analysis']], ['worker', 'worker', null, 2, 'worker', ['analysis']]]) {
    const [id, actor, agent] = [0, 1, 2].map(() => randomUUID());
    other[key] = id;
    await stored(db, "insert into public.actors(id,name,system_prompt) values($1,$2,'Fixture agent.')", [actor, 'Fixture second ' + key]);
    await stored(db, 'insert into public.managed_agents(id,actor_id,config) values($1,$2,$3)', [agent, actor, {name: 'Second ' + key, instructions: 'Fixture agent.', research: false, attachments: false, development: false, maxActiveTasks: 2, maxInputChars: 16000, reviewMode: 'adaptive'}]);
    await stored(db, `insert into public.project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,depth,decision_needed,status,management_level)
      values($1,$2,$3,$4,$5,'implementation',$6,$7,'["Done"]',$8,1000000,now()+interval '10 hours',$9,$10,'active',$11)`,
    [id, ids.project, parent ?? other.manager, agent, kind, 'Second ' + key, 'Deliver the second area: ' + key, tools, depth, kind === 'manager', level]);
  }
  const turnOf = async () => {
    for (let pass = 0; pass < 8; pass++) {
      const {schedule} = await tick(db);
      if ([ids.manager, other.manager].includes(schedule?.nodeId)) return {asked: schedule.nodeId};
      const claim = await claimAssignment(db);
      if (claim) return {claim, text: claim.job.instruction};
    }
    throw new Error('Nobody works');
  };
  const ran = [], ready = [{action: 'ready'}];
  let count = 0, given = false, review = null;
  for (let pass = 0; pass < 24 && !review; pass++) {
    const turn = await turnOf();
    if (turn.asked === other.manager) {
      await decide(db, given ? ready : [{...order(ids, 'developer', 'Second work.'), nodeId: other.worker, smart: {...order(ids, 'developer', 'Second work.').smart, parentObjective: 'Deliver the second area: manager'}}]);
      given = true;
    } else if (turn.asked) await decide(db, ran.includes('Second work.') ? ready : [order(ids, 'developer', 'Write ' + ++count + '.'), ...(count === 1 ? [order(ids, 'reviewer', 'Review it.')] : [])]);
    else if (turn.text === 'Review it.') review = turn.claim;
    else { ran.push(turn.text); await (turn.text === 'Write 1.' ? failJob(db, turn.claim.job.id, turn.claim.mission.id, 'Model output incomplete') : completeJob(db, turn.claim, {text: 'Done.'})); }
  }
  assert.ok(ran.includes('Second work.'), 'the second lead gets its turn: ' + ran.join(' '));
  const {results} = await scalar(db, 'select public.project_ordered_work_material($1,$2) m', [review.job.id, review.job.lease]);
  assert.deepEqual(results.map(r => r.step), ran.filter(text => /^Write [^1]/.test(text)), 'an order gets the newer results of its own lead only');
});
