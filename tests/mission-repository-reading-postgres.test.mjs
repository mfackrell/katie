import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';

// The reading of the repository that a specification is written and reviewed against. The context of an admitted mission
// can no longer change, so the reading has a record of its own: one for each mission, saved by the step that writes. This
// suite runs the release's own definitions (tests/fixtures/negative-outcomes-release.sql) with the migration exactly as
// written. Synthetic projects only; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const migration = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort()
  .filter(file => readFileSync(new URL(file, migrationDir), 'utf8').includes('create or replace function public.checkpoint_mission_repository_reading(')).at(-1);
const sql = migration ? readFileSync(new URL(migration, migrationDir), 'utf8') : '';
const LEASE = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const reading = (text = '1: a', extra = {}) => ({kind: 'read_only_repository_inspection', repository: 'owner/repo', sha: 'a'.repeat(40), observedAt: '2026-01-01T00:00:00Z', layout: {'lib/': 1},
  files: [{path: 'lib/a.ts', totalLines: 1, shownLines: 1, truncated: false, excerpt: text}], limitations: ['bounded'], ...extra});

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

// A specification mission whose given step runs with LEASE.
async function mission({kind = 'specification', role = 'compose', project = true} = {}) {
  const db = await release.fresh();
  await db.query(sql);
  const ids = await seed(db, {shape: 'direct', state: null}), id = await scalar(db, 'select gen_random_uuid() id'), job = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, `insert into public.agent_missions(id,objective,team,status,deadline,project_id,project_kind,project_evidence)
    select $1,'Write the specification',jsonb_agg(to_jsonb(a)),'running',now()+interval '1 hour',$2,$3,'{"reviewedResearch":{"text":"research"}}'::jsonb
    from (select * from public.managed_agents order by id limit 2) a`, [id, project ? ids.project : null, kind]);
  await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,lease,lease_until)
    select $1,$2,$3,$3,(m.team->0->>'id')::uuid,'Write','running',1,$4,now()+interval '6 minutes' from public.agent_missions m where m.id=$2`, [job, id, role, LEASE]);
  const save = (value = reading(), lease = LEASE, assignment = job) => scalar(db, 'select public.checkpoint_mission_repository_reading($1,$2,$3) r', [assignment, lease, JSON.stringify(value)]);
  const count = () => scalar(db, 'select count(*)::int n from public.mission_repository_readings');
  return {db, id, job, save, count};
}
const as = async (db, role, act) => {
  await db.query('set role ' + role);
  try { return await act(); } finally { await db.query('reset role'); }
};

test('the first reading of a mission is the one every later call gets, and the admitted mission itself stays unchanged', async () => {
  const m = await mission(), row = () => one(m.db, 'select to_jsonb(a) value from public.agent_missions a where id=$1', [m.id]);
  const original = await row();
  assert.deepEqual(await m.save(), reading());
  assert.deepEqual(await m.save(reading('1: later')), reading(), 'a repeated step does not replace what others may have seen');
  assert.deepEqual(await one(m.db, 'select mission_id,assignment_id,reading from public.mission_repository_readings'), {mission_id: m.id, assignment_id: m.job, reading: reading()});
  assert.deepEqual(await row(), original);
});
test('a step that lost its place saves nothing', async () => {
  const cases = [
    ['another lease', async () => {}, OTHER], ['no lease', async () => {}, null],
    ['an expired lease', m => stored(m.db, "update public.mission_assignments set lease_until=now()-interval '1 second' where id=$1", [m.job])],
    ['a lease without an end', m => stored(m.db, 'update public.mission_assignments set lease_until=null where id=$1', [m.job])],
    ['a finished step', m => stored(m.db, "update public.mission_assignments set status='completed' where id=$1", [m.job])],
    ['a stopped mission', m => stored(m.db, "update public.agent_missions set status='blocked' where id=$1", [m.id])],
    ['a mission past its time', m => stored(m.db, "update public.agent_missions set deadline=now()-interval '1 second' where id=$1", [m.id])],
  ];
  for (const [name, change, lease = LEASE] of cases) {
    const m = await mission();
    await change(m);
    assert.equal(await m.save(reading(), lease), null, name);
    assert.equal(await m.count(), 0, name);
  }
  const m = await mission();
  assert.equal(await m.save(reading(), LEASE, OTHER), null, 'an unknown step');
});
test('only the steps that write a project specification may save one', async () => {
  for (const role of ['compose', 'revise']) { const m = await mission({role}); await m.save(); assert.equal(await m.count(), 1, role); }
  for (const options of [{role: 'review'}, {role: 'plan'}, {role: 'work'}, {kind: 'research'}, {kind: 'development'}, {project: false}]) {
    const m = await mission(options);
    await assert.rejects(m.save(), /Only a step that writes a project specification reads its repository/, JSON.stringify(options));
    assert.equal(await m.count(), 0);
  }
});
test('an incomplete or oversized reading is refused', async () => {
  const m = await mission();
  for (const value of [{}, reading('x', {kind: 'other'}), reading('x', {sha: 'main'}), reading('x', {sha: null}), reading('x', {files: {}}), reading('x'.repeat(100000)), null, []]) {
    await assert.rejects(m.save(value), /Repository reading is incomplete or too large/, JSON.stringify(value)?.slice(0, 80));
  }
  assert.equal(await m.count(), 0);
  // The largest one the worker makes: 45,000 characters of excerpts beside its layout, its paths and what it says about itself.
  await m.save(reading('x'.repeat(75000)));
  assert.equal(await m.count(), 1);
});
test('only the server reads and saves, and it saves only through the function', async () => {
  const m = await mission();
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(as(m.db, role, () => m.save()), /permission denied/, role);
    await assert.rejects(as(m.db, role, () => m.count()), /permission denied/, role);
  }
  assert.deepEqual(await as(m.db, 'service_role', () => m.save()), reading());
  for (const statement of ["insert into public.mission_repository_readings values($1,$2,'{}')", 'update public.mission_repository_readings set assignment_id=$2 where mission_id=$1', 'delete from public.mission_repository_readings where mission_id=$1 and assignment_id=$2']) {
    await assert.rejects(as(m.db, 'service_role', () => m.db.query(statement, [m.id, m.job])), /permission denied/, statement);
  }
  assert.equal(await scalar(m.db, "select relrowsecurity r from pg_class where oid='public.mission_repository_readings'::regclass"), true);
  assert.equal(await scalar(m.db, "select has_table_privilege('service_role','public.mission_repository_readings','select') r"), true);
  assert.deepEqual((await m.db.query("select confdeltype t from pg_constraint where conrelid='public.mission_repository_readings'::regclass and contype='f'")).rows.map(r => r.t), ['c', 'c'], 'it goes with its mission');
});
test('the migration can be applied again without losing what is saved', async () => {
  const m = await mission();
  await m.save();
  await m.db.query(sql);
  assert.equal(await m.count(), 1);
  assert.deepEqual(await m.save(reading('1: later')), reading());
});
test('the migration waits for a running change of a mission instead of locking against it', {timeout: 60000}, async () => {
  const m = await mission(), {host, port, user, database} = m.db, worker = new m.db.constructor({host, port, user, database});
  await m.db.query('drop table public.mission_repository_readings');
  await worker.connect();
  try {
    await worker.query('begin; set local session_replication_role=replica');
    await worker.query("select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0))");
    await worker.query('update public.mission_assignments set updated_at=now() where id=$1', [m.job]);
    const migrated = m.db.query(sql).then(() => 'applied', error => error.message);
    while (!await scalar(worker, 'select exists(select from pg_locks where not granted) waits')) await new Promise(done => setTimeout(done, 20));
    await worker.query('update public.agent_missions set updated_at=now() where id=$1', [m.id]);
    await worker.query('commit');
    assert.equal(await migrated, 'applied');
  } finally { await worker.end(); }
  await m.save();
  assert.equal(await m.count(), 1);
});
