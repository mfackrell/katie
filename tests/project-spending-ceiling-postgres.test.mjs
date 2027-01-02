import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {startWholeSchema} from './helpers/whole-schema.mjs';
import {seed, stored, scalar, project, events, tick, claimAssignment} from './helpers/negative-outcomes-lifecycle.mjs';
import {NATIVE_WORKER} from '../scripts/benchmark/shared-native-policy.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// One ceiling for the whole project, on every migration as written: what was spent and what open calls still hold count
// over missions, assignments and retries; a call over it is refused before it is made, the project stands still with its
// work, and only its owner's own amount lets it go on. Synthetic projects only.
let whole;
before(async () => { whole = await startWholeSchema(); }, {timeout: 600000});
after(async () => { await whole?.stop(); });

const MODEL = 'openai:fixture-model', DOLLAR = 1000000;
// A covered project with an assignment at work; its model costs $3 and $15 per million tokens, $0.30 from the cache.
async function working({covered = true} = {}) {
  const db = await whole.fresh(), ids = await seed(db, {shape: 'direct', covered, state: 'queued'});
  await stored(db, 'update public.project_worker_contracts set token_limit=5000000 where id=$1', [ids.lifecycle.contract]);
  await stored(db, 'insert into public.chats(id,actor_id) select chat_id,actor_id from public.work_projects where id=$1 on conflict do nothing', [ids.project]);
  for (const name of ['fixture-model', 'coding-model']) await stored(db, `insert into public.model_registry(provider_name,model_id,normalized_model_id,pricing_status,pricing_verified_at,pricing_input_per_1m,pricing_output_per_1m,source_metadata)
    values('openai',$1,$1,'verified',now(),3,15,'{"routing_pricing":{"price":{"cachedInputNanoUsd":300}}}')`, [name]);
  await tick(db);
  return {db, ids, claim: await claimAssignment(db), row: await project(db, ids.project)};
}
const reserve = (db, claim, tokens = 20000, routing = false) => scalar(db, 'select public.try_reserve_mission_capacity($1,$2,gen_random_uuid(),$3,$4,$5) r', [claim.job.id, claim.job.lease, MODEL, tokens, routing]);
// A finished call of an earlier mission of the project, as its receipt records it.
const paid = (db, job, usage) => stored(db, `insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens,provider_receipt)
  values(gen_random_uuid(),$1,gen_random_uuid(),$2,'completed',$3::integer,$3::integer,jsonb_build_object('version',1,'pricingSnapshot','{"inputPerMillion":1,"outputPerMillion":1}'::jsonb,'receipt',jsonb_build_object('usage',$4::jsonb)))`,
[job, MODEL, usage.input_tokens + usage.output_tokens, JSON.stringify(usage)]);
// At the price that was recorded with it, one token costs a millionth of a dollar.
const spend = (db, ids, dollars) => paid(db, ids.developmentJob, {input_tokens: 0, output_tokens: Math.round(dollars * DOLLAR)});
const spending = async (db, ids) => { const s = await scalar(db, 'select public.project_spending($1) r', [ids.project]); return {...s, spent: Number(s.spent), reserved: Number(s.reserved), ceiling: Number(s.ceiling)}; };
const hold = (db, ids, needed = null) => scalar(db, 'select public.project_spending_hold($1,$2) r', [ids.project, needed]);
const authorize = (db, ids, row, dollars, actor = row.actor_id) => scalar(db, 'select public.project_authorize_spending($1,$2,$3,$4) r', [ids.project, actor, row.chat_id, Math.round(dollars * DOLLAR)]);
const told = (db, row) => db.query("select content from public.messages where chat_id=$1 and content like '%spending limit%'", [row.chat_id]).then(r => r.rows.map(m => m.content));

test('a call costs what its provider counted, cached input at its lower price; an open call costs the most it can', async () => {
  const {db, ids} = await working();
  const cost = (model, tokens, usage = null, price = null, unit = null) => scalar(db, 'select public.project_call_cost($1,$2,$3,$4,$5)::float8 c', [model, tokens, usage && JSON.stringify(usage), price && JSON.stringify(price), unit]);
  assert.equal(await cost(MODEL, 1, {input_tokens: 100000, output_tokens: 2000, input_tokens_details: {cached_tokens: 90000}}), 10000 * 3 + 90000 * 0.3 + 2000 * 15);
  assert.equal(await cost('fixture-model', 1, {input_tokens: 1000, output_tokens: 10}), 3150, 'a coding run names its model without the provider');
  assert.equal(await cost('fixture-model', 1, {input_tokens: 1000, output_tokens: 10}, {inputPerMillion: 2, outputPerMillion: 10}), 2100, 'the price that was recorded with the call');
  // Without the provider's count: the largest reply at the output price, the rest as input that came from no cache.
  assert.equal(await cost('fixture-model', 60000), 20000 * 15 + 40000 * 3);
  // The longest answer that a mission can ask for, its thought included, is held at the price of an answer.
  const {LARGEST_MISSION_REPLY, THINKING_ROOM, missionOutputLimit} = modules()('@/lib/missions/request-budget'), texts = [];
  for (const role of ['plan', 'work', 'compose', 'revise', 'review']) for (const project_kind of ['research', 'specification', 'development', null]) for (const projectProfile of ['game', 'software']) for (const version of [1, 2])
    texts.push(missionOutputLimit({mission: {project_id: ids.project, project_kind, objective: 'Deliver the complete outcome.', project_evidence: {projectProfile, specificationBudget: {version}}}, job: {role, payload: {}}}, 'Independent assessment:\n'));
  assert.equal(Math.max(...texts) + THINKING_ROOM, LARGEST_MISSION_REPLY);
  assert.equal(await cost(MODEL, LARGEST_MISSION_REPLY), LARGEST_MISSION_REPLY * 15);
  assert.equal(await cost(MODEL, LARGEST_MISSION_REPLY + 2000), LARGEST_MISSION_REPLY * 15 + 2000 * 3);
  assert.equal(await cost(MODEL, 5000), 5000 * 15);
  const body = readFileSync('supabase/migrations/20270101140000_project_spending_ceiling.sql', 'utf8');
  assert.ok(body.includes('else ' + NATIVE_WORKER.replyTokens + ' end reply'), 'the reply of a coding run is the one that its gateway allows');
  // Written tokens of a provider's cache cost more, and a model without a price is never a free one.
  await stored(db, `insert into public.model_registry(provider_name,model_id,normalized_model_id,pricing_status,pricing_verified_at,pricing_input_per_1m,pricing_output_per_1m) values('anthropic','a','a','verified',now(),4,20)`);
  assert.equal(await cost('anthropic:a', 1, {input_tokens: 1000, output_tokens: 0, input_tokens_details: {cached_tokens: 0, cache_write_tokens: 1000}}), 5000);
  assert.equal(await cost('openai:unknown', 1000), 150000);
  assert.equal(await cost('openai:unknown', 1000, null, null, 8), 8000);
  assert.deepEqual(await spending(db, ids), {...await spending(db, ids), spent: 0, reserved: 0, ceiling: 5 * DOLLAR}, 'a project without a word of its owner has $5');
});

test('the ceiling holds over missions, assignments, retries, open calls and calls made at the same time', async () => {
  const {db, ids, claim} = await working();
  await spend(db, ids, 3);                                     // an earlier assignment of another mission
  assert.equal(await reserve(db, claim), true);                // $0.30 stays reserved until it is settled
  assert.deepEqual(await spending(db, ids).then(s => [s.spent, s.reserved]), [3 * DOLLAR, 0.3 * DOLLAR]);
  await spend(db, ids, 1.1);
  // Ten calls at once, each of which fits alone: the ledger admits two of them.
  const others = await Promise.all(Array.from({length: 10}, () => whole.connect(db.database)));
  const answers = await Promise.all(others.map(other => reserve(other, claim).catch(error => error.message)));
  await Promise.all(others.map(other => other.end()));
  assert.equal(answers.filter(answer => answer === true).length, 2);
  for (const refused of answers.filter(answer => answer !== true)) assert.match(refused, /^PROJECT_SPENDING_CEILING needed=300000 spent=4100000 reserved=900000 ceiling=5000000$/);
  // Neither a routing call, a retry with a new lease nor another assignment starts a count of its own.
  await assert.rejects(reserve(db, claim, 20000, true), /PROJECT_SPENDING_CEILING/);
  const lease = randomUUID();
  await stored(db, 'update public.mission_assignments set lease=$2,attempts=attempts+1 where id=$1', [claim.job.id, lease]);
  await assert.rejects(reserve(db, {job: {id: claim.job.id, lease}}), /PROJECT_SPENDING_CEILING/);
  // (The other guards of a coding call, which refuse this one for reasons of their own, are left out here.)
  for (const other of ['project_org_call_admission', 'project_package_call_admission', 'project_smart_call']) await db.query(`alter table public.mission_calls disable trigger ${other}`);
  const coding = job => db.query(`insert into public.mission_calls(id,job_id,lease,model,reserved_tokens) values(gen_random_uuid(),$1,$2,'coding-model',20000)`, [job, lease]);
  await assert.rejects(coding(ids.developmentJob), /PROJECT_SPENDING_CEILING/);
  for (const other of ['project_org_call_admission', 'project_package_call_admission', 'project_smart_call']) await db.query(`alter table public.mission_calls enable trigger ${other}`);
  // An open call that turned out cheaper gives its rest back; one whose outcome stays unknown does not.
  await stored(db, `update public.mission_calls set status='completed',actual_tokens=1000,provider_receipt='{"version":1,"receipt":{"usage":{"input_tokens":1000,"output_tokens":0}}}' where job_id=$1 and status='reserved'`, [claim.job.id]);
  assert.equal(await reserve(db, {job: {id: claim.job.id, lease}}), true);
  // A project that no standing authorization covers has the ceiling too; its other limits stay as they are.
  const plain = await working({covered: false});
  await spend(plain.db, plain.ids, 4.9);
  await assert.rejects(reserve(plain.db, plain.claim), /PROJECT_SPENDING_CEILING|ceiling exceeded/);
});

test('a project at its ceiling stands still with its work and is taken up by nothing but its owner’s amount', async () => {
  const {db, ids, claim, row} = await working();
  assert.equal(await hold(db, ids, 1000), null, 'there is room');
  await spend(db, ids, 4.9);
  await db.query('select public.commit_mission_work($1,$2,$3,$4,$5)', [claim.job.id, claim.job.lease, '{"detail":"x"}', '[]', 'waiting_external']);
  const before = await project(db, ids.project);
  assert.ok(await hold(db, ids, 300000));
  const held = await project(db, ids.project);
  assert.equal(held.status, 'blocked');
  assert.match(held.detail, /^Stopped: this project reached its spending limit\. It has used \$4\.90 of \$5\.00, .*Last progress: .*Next: .*"raise the spending limit to \$\.\.\."/s);
  for (const kept of ['phase', 'spec', 'approved_hash', 'verified_sha', 'cycles', 'milestone_index', 'active_mission_id', 'deadline']) assert.deepEqual(held[kept], before[kept], kept);
  assert.ok(await hold(db, ids)); assert.ok(await hold(db, ids, 1));
  assert.deepEqual([(await told(db, row)).length, (await events(db, ids.project, 'failure_held')).length], [1, 1], 'told once');
  // "Continue", a standing authorization, a release that changed something and the schedule lift nothing.
  assert.equal(await scalar(db, 'select public.project_retry_held_failure($1,$2,$3) r', [ids.project, row.actor_id, row.chat_id]), null);
  assert.equal((await scalar(db, "select public.control_work_project($1,$2,$3,'resume') r", [ids.project, row.actor_id, row.chat_id])).status, 'blocked');
  await stored(db, "update public.project_events set created_at=created_at-interval '3 days' where project_id=$1", [ids.project]);
  assert.equal(await scalar(db, 'select public.project_standing_resume($1,$2) r', [ids.project, JSON.stringify({changed: {from: 'a'.repeat(40), to: 'b'.repeat(40), files: ['lib/projects/store.ts']}})]), null);
  await db.query("select public.project_standing_resume_due($1)", ['b'.repeat(40)]);
  assert.notEqual((await scalar(db, 'select public.claim_work_project() c'))?.id, ids.project);
  assert.equal(await claimAssignment(db), null, 'no assignment of it is claimed');
  assert.equal((await project(db, ids.project)).status, 'blocked');
  // Nobody else's word, and not an amount that the next step could pass at once.
  assert.equal(await authorize(db, ids, row, 20, randomUUID()), null);
  assert.equal(await scalar(db, 'select public.project_spending_ceiling($1)::int c', [ids.project]), 5 * DOLLAR);
  for (const amount of [0, 1001]) await assert.rejects(authorize(db, ids, row, amount), /up to \$1000/);
  assert.deepEqual(await authorize(db, ids, row, 4.8).then(a => [a.status, a.held]), ['blocked', true], 'an amount below what is spent changes nothing but the amount');
  // The owner's amount: the project goes on from where it stood, and the amount is recorded with what was spent.
  const raised = await authorize(db, ids, row, 10);
  assert.deepEqual([raised.status, raised.held, Number(raised.ceiling)], ['running', false, 10 * DOLLAR]);
  const event = (await events(db, ids.project, 'spending_authorized')).at(-1).data;
  assert.deepEqual([Number(event.ceiling), Number(event.spent), event.actorId], [10 * DOLLAR, 4.9 * DOLLAR, row.actor_id]);
  const back = await project(db, ids.project);
  assert.deepEqual([back.status, back.impediment, back.active_mission_id], ['running', null, before.active_mission_id]);
  await stored(db, 'update public.mission_assignments set available_at=now() where id=$1', [claim.job.id]);
  assert.equal((await claimAssignment(db))?.job.id, claim.job.id, 'the assignment that waited goes on');
});

test('while other work of the project runs, the refused step waits; the stop ends when there is room for that step again', async () => {
  const {db, ids, claim, row} = await working();
  await spend(db, ids, 4.4);
  assert.equal(await reserve(db, claim, 60000), true);           // the answer that is on its way can cost $0.52
  assert.ok(await hold(db, ids, 300000), 'there is no room now');
  assert.equal((await project(db, ids.project)).status, 'running', 'an answer that is paid for is not thrown away');
  await db.query('select public.commit_mission_work($1,$2,$3,$4,$5)', [claim.job.id, claim.job.lease, '{"detail":"x"}', '[]', 'waiting_external']);
  assert.ok(await hold(db, ids, 300000));
  assert.equal((await project(db, ids.project)).status, 'blocked', 'nothing else runs, and the reservation is still open');
  const goOn = () => scalar(db, 'select public.project_retry_held_failure($1,$2,$3) r', [ids.project, row.actor_id, row.chat_id]);
  assert.equal(await goOn(), null);
  await stored(db, `update public.mission_calls set status='completed',actual_tokens=1000,provider_receipt='{"version":1,"receipt":{"usage":{"input_tokens":1000,"output_tokens":0}}}' where job_id=$1 and status='reserved'`, [claim.job.id]);
  assert.equal(await hold(db, ids, 1), null); assert.ok(await hold(db, ids, 2000000), 'not for a step that costs more');
  const back = await goOn();
  assert.deepEqual([back.status, back.impediment, await scalar(db, 'select public.project_spending_ceiling($1)::int c', [ids.project])], ['running', null, 5 * DOLLAR]);
  assert.equal((await told(db, row)).length, 1);
});

test('no coding run starts with too little left for a request; a paused project stays paused and a repeated failure keeps its reason', async () => {
  const {db, ids, row} = await working();
  await stored(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority)
    select gen_random_uuid(),$1,$2,$3,gen_random_uuid(),'example/demo-game','coding-model',repeat('a',64),3000000,now()+interval '1 day',$4,$5,$5,'{"version":"ordinary-developer-v1"}'`, [ids.owner, ids.actor, ids.chat, ids.project, ids.developmentJob]);
  await spend(db, ids, 4.3);
  assert.equal(await hold(db, ids), null);                     // 20,000 tokens of reply and 100,000 of request: $0.60
  await spend(db, ids, 0.2);
  assert.ok(await hold(db, ids));
  await stored(db, "update public.work_projects set status='paused',detail='Paused',impediment=null where id=$1", [ids.project]);
  assert.ok(await hold(db, ids), 'nothing is dispatched for it');
  await spend(db, ids, 0.5);
  assert.equal((await scalar(db, "select public.control_work_project($1,$2,$3,'resume') r", [ids.project, row.actor_id, row.chat_id])).status, 'paused');
  const paused = await authorize(db, ids, row, 40);
  assert.deepEqual([paused.status, (await project(db, ids.project)).detail], ['paused', 'Paused'], 'an amount starts nothing that its owner paused');
  await authorize(db, ids, row, 4);
  await stored(db, "update public.work_projects set status='running' where id=$1", [ids.project]);
  await scalar(db, 'select public.project_hold_failure($1,null,$2,$3) r', [ids.project, 'Stopped: another reason', '{"kind":"blocked"}']);
  assert.ok(await hold(db, ids));
  assert.equal((await project(db, ids.project)).detail, 'Stopped: another reason');
  await authorize(db, ids, row, 40);
  assert.equal((await project(db, ids.project)).status, 'blocked', 'more money solves no defect');
  for (const [role, allowed] of [['service_role', true], ['authenticated', false], ['anon', false]])
    for (const name of ['project_spending(uuid)', 'project_spending_hold(uuid,numeric)', 'project_authorize_spending(uuid,uuid,uuid,bigint)'])
      assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3)', [role, 'public.' + name, 'execute']), allowed, role + ' ' + name);
  assert.equal(await scalar(db, "select has_table_privilege('service_role','public.project_spending_ceilings','insert,update,delete') p"), false, 'no code of the application sets a ceiling by itself');
});
