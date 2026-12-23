import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';

// The mission worker takes at most three pieces of work every minute. An open coding run is looked at again a minute after
// every look, and its assignment is older than the later steps of other projects. This suite runs the two migrations, exactly
// as written, in an isolated PostgreSQL on claim functions reduced to the end of a lease, the number of open leases and their
// selection, verbatim. Synthetic rows only.
const dir = new URL('../supabase/migrations/', import.meta.url);
const text = name => { const found = readdirSync(dir).filter(file => file.endsWith(name)); assert.equal(found.length, 1, name); return readFileSync(new URL(found[0], dir), 'utf8'); };
const sql = text('_due_work_takes_turns.sql'), dead = text('_work_of_a_dead_worker_takes_its_turn.sql');
const signatures = ['claim_mission_work_release(p_release text)', 'claim_mission_work_release_epoch(p_release text,p_epoch bigint,p_deployment text)'];
const claimFunction = signature => `create or replace function public.${signature} returns uuid language plpgsql set search_path to 'public' as $function$
 declare j mission_assignments;
 begin
  update mission_assignments j0 set status='waiting_external',lease=null,lease_until=null,detail='Worker lease expired; prior model-call reservation remains charged.',updated_at=now()
   where j0.status='running' and lease_until<=now();
  if (select count(*) from mission_assignments where status='running' and lease_until>now())>=3 then return null; end if;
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
// Coding runs are open whose look dies every time: nothing is saved and the lease ends after six minutes. Returns the pass
// that takes a step of another project. The clock is the real one here, so the rows move by a minute and not the time.
const passesBesideDyingLooks = async (call, runs) => {
  await db.query('truncate agent_missions,mission_assignments');
  const due = async minutes => { const j = await job(0, 0); await db.query("update mission_assignments set created_at=now()+$2*interval '1 minute',available_at=now()+$2*interval '1 minute' where id=$1", [j, minutes]); return j; };
  for (let i = 0; i < runs; i++) await due(-2);
  let step = null;
  for (let pass = 1; pass <= 60; pass++) {
    await db.query("update clock set minute=now()+interval '5 seconds'");
    for (let i = 0; i < 3; i++) {
      const taken = await value(call);
      if (!taken) break;
      if (taken === step) return pass - 3;
      await db.query("update mission_assignments set lease=gen_random_uuid(),lease_until=now()+interval '6 minutes' where id=$1", [taken]);
    }
    if (pass === 3) step = await due(0);
    await db.query("update mission_assignments set created_at=created_at-interval '1 minute',available_at=available_at-interval '1 minute',lease_until=lease_until-interval '1 minute'");
  }
  return null;
};
const calls = ["select public.claim_mission_work_release('release')", "select public.claim_mission_work_release_epoch('release',1,'deployment')"];
const definitions = () => value("select md5(string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),'' order by p.proname)) from pg_proc p where p.proname like 'claim_mission_work_release%'");

before(async () => {
  cluster = await startCluster('due-work-takes-turns-');
  db = await cluster.connect();
  await db.query(`create table agent_missions(id uuid primary key, status text not null);
    create table mission_assignments(id uuid primary key, mission_id uuid not null, job_key text not null, status text not null, created_at timestamptz not null, available_at timestamptz not null,
      lease uuid, lease_until timestamptz, detail text, updated_at timestamptz);
    create table clock(minute timestamptz not null); insert into clock values(now());`);
  for (const signature of signatures) await db.query(claimFunction(signature));
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

test('before the change six open coding runs take every place, and the step of another project is never taken', async () => {
  for (const call of calls) assert.deepEqual([await passes(call, 5), await passes(call, 6)], [1, null]);
});

test('work is taken in the order it became due: the step goes on although many coding runs are open', async () => {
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

test('work whose worker died waits behind the work that became due before', async () => {
  for (const call of calls) assert.deepEqual([await passesBesideDyingLooks(call, 2), await passesBesideDyingLooks(call, 3)], [1, null], 'three runs that no worker can look at to the end take every place for ever');
  await db.query(dead);
  const applied = await definitions();
  await db.query(dead);
  await db.query(sql);
  assert.equal(await definitions(), applied, 'the second time changes nothing');
  // At most every open run comes first once.
  for (const call of calls) for (const runs of [1, 2, 3, 6]) {
    const pass = await passesBesideDyingLooks(call, runs);
    assert.ok(pass !== null && pass <= 7 * Math.ceil(runs / 3), `${runs} runs whose look dies: taken in pass ${pass}`);
  }
  for (const call of calls) assert.ok(await passes(call, 6) <= 3);
});

test('a claim function with another text stops the migration that would change it, and nothing is changed', async () => {
  for (const [migration, change] of [[sql, ['a.created_at,a.job_key', 'a.job_key']], [dead, ['lease=null,lease_until=null', 'lease_until=null,lease=null']]]) {
    await db.query(claimFunction(signatures[0]));
    await db.query(claimFunction(signatures[1]).replace(...change));
    const known = await definitions();
    await assert.rejects(db.query(migration), /Unexpected definition of public\.claim_mission_work_release_epoch/);
    await db.query('rollback');
    assert.equal(await definitions(), known);
  }
});
