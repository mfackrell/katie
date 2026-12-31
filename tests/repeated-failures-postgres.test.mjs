import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {startWholeSchema} from './helpers/whole-schema.mjs';
import {seed, stored, one, scalar, project, events} from './helpers/negative-outcomes-lifecycle.mjs';

// What the database does with a failure that repeats, on every migration as written: the project itself says that it
// stands still, nothing takes it up, and each correction or word of the owner is good for one further round.
let whole;
before(async () => { whole = await startWholeSchema(); }, {timeout: 600000});
after(async () => { await whole?.stop(); });

const DETAIL = 'Stopped: The testing environment failed before any test of the project ran, 2 times in the same way.\n\nLast progress: code saved as commit a94185bfcaf0.\n\nNext: The testing environment has to be corrected.';
const IMPEDIMENT = {kind: 'blocked', step: 'development', impediment: 'Refusing to hide candidate artifacts', attempted: ['2 runs'], minimumAction: 'Correct the testing environment.', lastProgress: 'code saved as commit a94185bfcaf0.'};
const COORDINATION = 'Project coordination error: Error; the same thing broke';
const FROM = 'a'.repeat(40), TO = 'b'.repeat(40);

async function covered(db) {
  const ids = await seed(db, {shape: 'direct', covered: true, state: null});
  await stored(db, 'insert into public.chats(id,actor_id) select chat_id,actor_id from public.work_projects where id=$1 on conflict do nothing', [ids.project]);
  ids.task = await scalar(db, 'select gen_random_uuid()');
  const row = await project(db, ids.project);
  await stored(db, `insert into public.agent_tasks(id,agent_id,actor_id,chat_id,snapshot,definition_version,kind,initial_input,input,request_id,status)
    values($1,$2,$3,$4,(select snapshot from public.agent_tasks where agent_id=$2 limit 1),1,'development','Build it','Build it',$5,'blocked')`, [ids.task, ids.agents.developer, row.actor_id, row.chat_id, 'request-' + ids.task]);
  return ids;
}
const hold = (db, ids, detail = DETAIL, task = ids.task) => scalar(db, 'select public.project_hold_failure($1,$2,$3,$4) r', [ids.project, task, detail, JSON.stringify(IMPEDIMENT)]);
const status = (db, ids, value, detail) => stored(db, 'update public.work_projects set status=$2,detail=$3,impediment=null,lease=null,lease_until=null where id=$1', [ids.project, value, detail]);
const named = async (db, ids, event) => (await events(db, ids.project)).filter(e => e.event === event);

test('a project whose worker is stopped on a repeated failure says so, once, and nothing takes it up', async () => {
  const db = await whole.fresh(), ids = await covered(db);
  await status(db, ids, 'running', 'Delivery continues under the existing owner authorization.');
  const work = await project(db, ids.project);
  assert.equal(await hold(db, ids), true);
  const held = await project(db, ids.project);
  assert.deepEqual([held.status, held.detail, held.impediment.impediment, held.impediment.lastProgress, held.impediment.minimumAction], ['blocked', DETAIL, IMPEDIMENT.impediment, IMPEDIMENT.lastProgress, IMPEDIMENT.minimumAction]);
  for (const kept of ['phase', 'spec', 'approved_hash', 'verified_sha', 'cycles', 'milestone_index', 'active_mission_id', 'token_allowance', 'deadline'])
    assert.deepEqual(held[kept], work[kept], kept + ' is untouched: the finished work stays');
  const told = () => db.query('select content from public.messages where chat_id=$1', [held.chat_id]).then(r => r.rows.filter(m => m.content.includes('Refusing to hide') || m.content.includes('2 times in the same way')));
  assert.equal((await told()).length, 1, 'the owner is told');
  assert.equal(await hold(db, ids), false, 'the same blocker is stated once');
  assert.deepEqual([(await named(db, ids, 'failure_held')).length, (await told()).length], [1, 1]);
  // Neither the scheduler nor the standing resume nor another recovery starts anything for it.
  await stored(db, "update public.project_events set created_at=created_at-interval '3 days' where project_id=$1", [ids.project]);
  assert.notEqual((await scalar(db, 'select public.claim_work_project() c'))?.id, ids.project);
  assert.equal(await scalar(db, 'select public.project_standing_resume($1) r', [ids.project]), null);
  await db.query('select public.discover_recovery_cases()');
  assert.equal(await scalar(db, "select count(*)::int from public.recovery_cases where source_type='project' and source_id=$1", [ids.project]), 0);
  // Another stop of the project is not written over, and a finished or stopped project is left alone.
  for (const [state, detail] of [['blocked', 'Stopped by a usage limit'], ['paused', 'Paused'], ['stopped', 'Stopped']]) {
    await status(db, ids, state, detail);
    assert.equal(await hold(db, ids), false, state); assert.equal((await project(db, ids.project)).detail, detail);
  }
  await status(db, ids, 'running', 'x');
  await stored(db, "update public.agent_tasks set status='submitted' where id=$1", [ids.task]);
  assert.equal(await hold(db, ids), false, 'a task that went on is not a blocker');
});

test('a held project that goes on is at work again and carries no stale blocker; the owner can ask for one attempt', async () => {
  const db = await whole.fresh(), ids = await covered(db), row = await project(db, ids.project);
  const again = () => scalar(db, 'select public.project_retry_held_failure($1,$2,$3) r', [ids.project, row.actor_id, row.chat_id]);
  await status(db, ids, 'running', 'x');
  assert.equal(await again(), null, 'nothing is held');
  await hold(db, ids);
  assert.equal(await scalar(db, 'select public.project_retry_held_failure($1,gen_random_uuid(),$2) r', [ids.project, row.chat_id]), null, 'only its owner');
  const answer = await again();
  assert.deepEqual([answer.status, (await named(db, ids, 'resume')).length], ['blocked', 1], 'the word is recorded; the delivery upkeep makes the attempt');
  await db.query("update public.work_projects set status='running',detail='Delivery continues' where id=$1", [ids.project]);
  const running = await project(db, ids.project);
  assert.deepEqual([running.status, running.impediment], ['running', null]);
  await status(db, ids, 'blocked', 'Another stop');
  assert.equal(await again(), null, 'a later stop of another kind is no held failure');
  for (const [role, allowed] of [['service_role', true], ['authenticated', false], ['anon', false]])
    for (const name of ['project_hold_failure(uuid,uuid,text,jsonb)', 'project_retry_held_failure(uuid,uuid,uuid)', 'project_standing_resume_due(text)'])
      assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3)', [role, 'public.' + name, 'execute']), allowed, role + ' ' + name);
});

test('a round of the earlier release, which recorded no commit, is followed by one more that does', async () => {
  const db = await whole.fresh(), ids = await covered(db), answers = [];
  for (let turn = 0; turn < 3; turn++) {
    await stored(db, "update public.work_projects set status='blocked',detail=$2 where id=$1", [ids.project, COORDINATION]);
    await stored(db, "insert into public.project_events(project_id,event,data) values($1,'block','{}')", [ids.project]);
    await stored(db, "update public.project_events set created_at=created_at-interval '2 hours' where project_id=$1", [ids.project]);
    // The running app calls the function without a release until the new one is deployed.
    const answer = await scalar(db, turn ? "select public.project_standing_resume_due('" + TO + "') r" : 'select public.project_standing_resume_due() r');
    answers.push([answer.resumed.length, (answer.repeated ?? []).map(row => row.release)]);
  }
  assert.deepEqual(answers, [[1, []], [1, []], [0, [TO]]]);
});

test('a stop that comes back unchanged after its one round is held; a correction or the owner gives one more round', async () => {
  const db = await whole.fresh(), ids = await covered(db);
  const later = () => stored(db, "update public.project_events set created_at=created_at-interval '2 hours' where project_id=$1", [ids.project]);
  const due = release => scalar(db, 'select public.project_standing_resume_due($1) r', [release]);
  const failsAgain = async (detail = COORDINATION) => {
    await stored(db, "update public.work_projects set status='blocked',detail=$2,impediment=null where id=$1", [ids.project, detail]);
    await stored(db, "insert into public.project_events(project_id,event,data,created_at) values($1,'block','{}',clock_timestamp())", [ids.project]); await later();
  };
  const mine = list => (list ?? []).filter(row => row.projectId === ids.project).length;
  await failsAgain();
  assert.equal(mine((await due(FROM)).resumed), 1, 'the first stop may be transient: one round');
  assert.equal((await named(db, ids, 'standing_project_retry')).at(-1).data.release, FROM);
  await failsAgain(COORDINATION);
  for (let pass = 0; pass < 5; pass++) {
    const answer = await due(TO); await later();
    assert.deepEqual([mine(answer.resumed), mine(answer.repeated)], [0, 1]);
  }
  const held = await project(db, ids.project);
  assert.equal(held.status, 'blocked');
  assert.match(held.detail, /^Stopped: .*failed again in the same way: .*the same thing broke\s+Last progress: .*\s+Next: /s);
  assert.deepEqual([(await named(db, ids, 'failure_held')).length, (await named(db, ids, 'standing_project_retry')).length], [1, 1], 'told once, and not started again however often the pass runs');
  // A release that changed the failed step, named with its files; an attested change without files, or from another release, is none.
  const resume = changed => scalar(db, 'select public.project_standing_resume($1,$2) r', [ids.project, JSON.stringify({changed})]);
  for (const changed of [{from: FROM, to: TO, files: []}, {from: TO, to: FROM, files: ['lib/projects/store.ts']}, {from: FROM, to: TO}]) assert.equal((await resume(changed)).repeated, true, JSON.stringify(changed));
  assert.equal((await resume({from: FROM, to: TO, files: ['lib/projects/store.ts']})).resumed, true);
  assert.deepEqual([(await project(db, ids.project)).impediment, (await named(db, ids, 'standing_project_retry')).at(-1).data.release], [null, TO]);
  await failsAgain();
  assert.equal(mine((await due(TO)).repeated), 1, 'the correction did not help: held again at once');
  const row = await project(db, ids.project);
  await scalar(db, 'select public.project_retry_held_failure($1,$2,$3) r', [ids.project, row.actor_id, row.chat_id]);
  assert.equal(mine((await due(TO)).resumed), 1, 'one round on the owner\'s word');
  await failsAgain();
  assert.deepEqual(await due(TO).then(a => [mine(a.resumed), mine(a.repeated)]), [0, 1]);
  // That a mission started is no progress: the same stop after it is still the same.
  await stored(db, "insert into public.project_events(project_id,event,data,created_at) values($1,'child','{}',clock_timestamp())", [ids.project]);
  await failsAgain();
  assert.equal(mine((await due(TO)).repeated), 1);
  // Another failure gets its own round, but it does not make the first one new, and after three rounds without progress none follows.
  await failsAgain('Project coordination error: Error; something else');
  assert.equal(mine((await due(TO)).repeated), 1, 'the third round has been used');
  await stored(db, "insert into public.project_events(project_id,event,data,created_at) values($1,'advance','{}',clock_timestamp())", [ids.project]);
  for (const [detail, resumed] of [[COORDINATION, 1], ['Project coordination error: Error; something else', 1], [COORDINATION, 0]]) {
    await failsAgain(detail);
    assert.equal(mine((await due(TO)).resumed), resumed, detail);
  }
});
