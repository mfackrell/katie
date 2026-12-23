import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';

// The mission worker takes at most three pieces of work every minute. An open coding run is looked at again a minute after
// every look, and its assignment is older than the later steps of other projects. This suite runs the migration, exactly as
// written, in an isolated PostgreSQL on claim functions reduced to their selection, verbatim. Synthetic rows only.
const dir = new URL('../supabase/migrations/', import.meta.url);
const migration = readdirSync(dir).filter(file => file.endsWith('_due_work_takes_turns.sql'));
const sql = migration.length === 1 ? readFileSync(new URL(migration[0], dir), 'utf8') : '';
const signatures = ['claim_mission_work_release(p_release text)', 'claim_mission_work_release_epoch(p_release text,p_epoch bigint,p_deployment text)'];
const claimFunction = signature => `create or replace function public.${signature} returns uuid language plpgsql set search_path to 'public' as $function$
 declare j mission_assignments;
 begin
  select a.* into j from mission_assignments a join agent_missions b on b.id=a.mission_id
   where b.status='running' and a.status in ('queued','waiting_external') and a.available_at<=(select minute from clock)
   order by a.created_at,a.job_key limit 1 for update of a skip locked;
  update mission_assignments set status='running' where id=j.id;
  return j.id;
 end $function$;`;
let cluster, db, sequence = 0;
const id = () => '60000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');
const value = async (text, args = []) => Object.values((await db.query(text, args)).rows[0])[0];
const job = async (created, available, key = 'work') => {
  const m = id(), j = id(); await db.query("insert into agent_missions values($1,'running')", [m]);
  await db.query("insert into mission_assignments values($1,$2,$3,'queued',$4,$5)", [j, m, key, at(created), at(available)]); return j;
};
const at = minutes => new Date(Date.UTC(2030, 0, 1) + minutes * 60000);
// A number of coding runs is open, and one planning step becomes due after their first look. Returns the pass that takes it.
const passes = async (call, runs) => {
  await db.query('truncate agent_missions,mission_assignments');
  const open = new Set(); for (let i = 0; i < runs; i++) open.add(await job(i / 100, i / 100));
  let step = null;
  for (let pass = 1; pass <= 40; pass++) {
    await db.query('update clock set minute=$1', [at(pass)]);
    for (let i = 0; i < 3; i++) {
      const taken = await value(call);
      if (taken === step && step) return pass - 3;
      // The look ends a few seconds later; the next one is due a minute after that.
      if (taken) await db.query("update mission_assignments set status='waiting_external',available_at=$2 where id=$1", [taken, at(pass + 1.1)]);
    }
    if (pass === 3) step = await job(3.5, 3.5);
  }
  return null;
};
const calls = ["select public.claim_mission_work_release('release')", "select public.claim_mission_work_release_epoch('release',1,'deployment')"];
const definitions = () => value("select md5(string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),'' order by p.proname)) from pg_proc p where p.proname like 'claim_mission_work_release%'");

before(async () => {
  cluster = await startCluster('due-work-takes-turns-');
  db = await cluster.connect();
  await db.query(`create table agent_missions(id uuid primary key, status text not null);
    create table mission_assignments(id uuid primary key, mission_id uuid not null, job_key text not null, status text not null, created_at timestamptz not null, available_at timestamptz not null);
    create table clock(minute timestamptz not null); insert into clock values(now());`);
  for (const signature of signatures) await db.query(claimFunction(signature));
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

test('before the change six open coding runs take every place, and the step of another project is never taken', async () => {
  for (const call of calls) assert.deepEqual([await passes(call, 5), await passes(call, 6)], [1, null]);
});

test('work is taken in the order it became due: the step goes on although many coding runs are open', async () => {
  assert.equal(migration.length, 1, 'the migration exists');
  await db.query(sql);
  const applied = await definitions();
  await db.query(sql);
  assert.equal(await definitions(), applied, 'the second time changes nothing');
  for (const call of calls) for (const runs of [1, 5, 6, 12]) {
    const pass = await passes(call, runs);
    assert.ok(pass !== null && pass <= Math.ceil(runs / 3) + 1, `${runs} open runs: taken in pass ${pass}`);
  }
  // Steps that became due at the same moment are taken in the order they had before.
  await db.query('truncate agent_missions,mission_assignments');
  const later = await job(2, 5, 'a'), second = await job(1, 5, 'b'), first = await job(1, 5, 'a');
  await db.query('update clock set minute=$1', [at(6)]);
  assert.deepEqual([await value(calls[0]), await value(calls[1]), await value(calls[0])], [first, second, later]);
});

test('a claim function with another selection stops the migration and nothing is changed', async () => {
  await db.query(claimFunction(signatures[1]).replace('a.created_at,a.job_key', 'a.job_key'));
  const known = await definitions();
  await assert.rejects(db.query(sql), /Unexpected definition of public\.claim_mission_work_release_epoch/);
  await db.query('rollback');
  assert.equal(await definitions(), known);
});
