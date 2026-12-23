import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';

// A saved team allows a worker one active task. That count covered every project of the worker, so the plan of one project
// waited for the coding run of another. The work of a covered project now counts within that project only, and a task that is
// open already is never stopped by another project. The function and the migration are loaded exactly as written into an isolated
// PostgreSQL. Synthetic rows only; no real identifiers.
const dir = 'supabase/migrations/', first = '20261016234048_autonomous_missions.sql';
const migration = readdirSync(dir).filter(file => file.endsWith('_worker_serves_every_project.sql'));
const sql = migration.length === 1 ? readFileSync(dir + migration[0], 'utf8') : '';
const original = readFileSync(dir + first, 'utf8').match(/create function public\.active_managed_work\([\s\S]*?\$\$;/)[0];
const worker = '10000000-0000-4000-8000-000000000001', other = '10000000-0000-4000-8000-000000000002';
let sequence = 0;
const id = () => '20000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');

let cluster, db;
const value = async (text, args = []) => Object.values((await db.query(text, args)).rows[0])[0];
const within = async check => { await db.query('begin'); try { return await check(); } finally { await db.query('rollback'); } };
const project = async covered => { const p = id(); if (covered) await db.query('insert into covered values($1)', [p]); return p; };
const mission = async (projectId, status = 'running') => { const m = id(); await db.query('insert into agent_missions values($1,$2,$3)', [m, projectId, status]); return m; };
const job = async (missionId, {agent = worker, status = 'queued', minutes = null} = {}) => {
  const j = id(); await db.query("insert into mission_assignments values($1,$2,$3,$4,now()+$5*interval '1 minute')", [j, missionId, agent, status, minutes]); return j;
};
const running = {status: 'running', minutes: 5};
// A coding run is a task with the identity of its assignment; a task started by hand has no assignment.
const task = async (taskId, status = 'submitted', agent = worker) => { await db.query('insert into agent_tasks values($1,$2,$3)', [taskId, agent, status]); return taskId; };
const coding = async projectId => task(await job(await mission(projectId), {status: 'waiting_external'}));
const active = (asks, agent = worker) => value('select public.active_managed_work($1,$2)::int', [agent, asks]);
const definition = () => value(`select md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')) from pg_proc p where p.oid='public.active_managed_work(uuid,uuid)'::regprocedure`);

before(async () => {
  cluster = await startCluster('worker-serves-every-project-');
  db = await cluster.connect();
  await db.query(`
    create role anon; create role authenticated; create role service_role;
    create table agent_missions(id uuid primary key, project_id uuid, status text not null);
    create table mission_assignments(id uuid primary key, mission_id uuid not null, agent_id uuid not null, status text not null, lease_until timestamptz);
    create table agent_tasks(id uuid primary key, agent_id uuid not null, status text not null);
    create table covered(project_id uuid primary key);
    create function public.project_usage_metered(p_project uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from covered where project_id=p_project) $$;
    ${original}
    revoke all on function public.active_managed_work(uuid,uuid) from public,anon,authenticated;
    grant execute on function public.active_managed_work(uuid,uuid) to service_role;`);
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

test('before the change the coding run of one project keeps the plan of another project waiting', () => within(async () => {
  const [a, b] = [await project(true), await project(true)];
  await coding(a);
  assert.equal(await active(await job(await mission(b))), 1);
}));

test('the migration is applied as written, keeps the grants, and changes nothing the second time', async () => {
  assert.equal(migration.length, 1, 'the migration exists');
  await db.query(sql);
  const applied = await definition();
  await db.query(sql);
  assert.equal(await definition(), applied);
  for (const [role, may] of [['service_role', true], ['anon', false], ['authenticated', false]])
    assert.equal(await value("select has_function_privilege($1,'public.active_managed_work(uuid,uuid)','execute')", [role]), may, role);
  await within(async () => {
    await db.query("create or replace function public.active_managed_work(p_agent uuid,p_exclude uuid default null) returns bigint language sql as 'select 0::bigint'");
    await assert.rejects(db.query(sql.replace(/^begin;$/m, '').replace(/^commit;$/m, '')), /Unexpected definition of active_managed_work/, 'a text nobody knows is not overwritten');
  });
});

test('an assignment of a covered project does not wait for the work of another project', () => within(async () => {
  const [a, b, limited] = [await project(true), await project(true), await project(false)];
  await coding(a);                                                   // the coding run of another covered project
  await job(await mission(a), running);                              // a mission step of it
  await coding(limited);                                             // a coding run of a project whose usage is limited
  await job(await mission(null), running);                           // a mission without a project
  await task(id(), 'running');                                       // a task started by hand
  assert.equal(await active(await job(await mission(b))), 0);
}));

test('within its own project the worker does one thing at a time', () => within(async () => {
  const a = await project(true), first = await mission(a), code = await coding(a), next = await job(first);
  assert.equal(await active(next), 1, 'its coding run is open');
  assert.equal(await active(code), 0, 'the coding run does not wait for itself');
  await job(await mission(a), running);
  assert.equal(await active(next), 2, 'and a step of another mission of the project runs');
  assert.equal(await active(next, other), 0, 'another worker of the team is free');
}));

test('everything else is counted together as before: limited projects, tasks started by hand, and a question without an assignment', () => within(async () => {
  const [limited, second] = [await project(false), await project(false)];
  await job(await mission(limited), running);
  await task(id(), 'pending');
  const asking = [await job(await mission(limited)), await job(await mission(second)), await job(await mission(null)), await task(id(), 'draft'), id(), null];
  const counts = async () => { const all = []; for (const asks of asking) all.push(await active(asks)); return all; };
  const alone = await counts(), now = await value("select pg_get_functiondef('public.active_managed_work(uuid,uuid)'::regprocedure)");
  await db.query(original.replace('create function', 'create or replace function'));
  assert.deepEqual([alone, await counts()], [Array(6).fill(2), Array(6).fill(2)], 'the same numbers as before the change');
  // The work of a covered project did not wait for them, so it does not keep them waiting either.
  const a = await project(true);
  await coding(a);
  await job(await mission(a), running);
  assert.deepEqual(await counts(), Array(6).fill(4), 'before the change it did');
  await db.query(now);
  assert.deepEqual(await counts(), Array(6).fill(2));
}));

test('a task that is open holds its place: a coding run is looked at until it ends, whatever was let in after it', () => within(async () => {
  const [a, b, limited, second] = [await project(true), await project(true), await project(false), await project(false)];
  const open = [await coding(limited), await coding(a), await coding(b), await task(id(), 'pending')];
  const counts = async () => { const all = []; for (const asks of open) all.push(await active(asks)); return all; };
  assert.deepEqual(await counts(), [0, 0, 0, 0]);
  // The owner withdraws the authorization while the runs are open: neither run waits for the other, and new work waits.
  await db.query('delete from covered');
  assert.deepEqual(await counts(), [0, 0, 0, 0]);
  assert.equal(await active(await job(await mission(second))), 4);
}));

test('a coding run that starts is counted a second time: the work of a covered project does not refuse it, other work does as before', () => within(async () => {
  const [a, limited] = [await project(true), await project(false)];
  await coding(a);
  const starts = await job(await mission(limited), running);         // its assignment was taken, its task is still a draft
  await task(starts, 'draft');
  assert.equal(await active(starts), 0);
  await task(id(), 'pending');
  assert.equal(await active(starts), 1);
}));

test('what is over is not counted: ended tasks, expired leases and stopped missions of the same project', () => within(async () => {
  const a = await project(true), asks = await job(await mission(a));
  for (const status of ['completed', 'failed', 'blocked', 'cancelled']) await task(await job(await mission(a), {status: 'waiting_external'}), status);
  await job(await mission(a), {status: 'running', minutes: -1});
  await job(await mission(a, 'stopped'), running);
  assert.equal(await active(asks), 0);
  // A step whose task is open counts once, not as a step and as a task.
  await task(await job(await mission(a), running), 'running');
  assert.equal(await active(asks), 1);
}));
