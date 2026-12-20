import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// The claim takes the oldest ready assignment of all missions and sets it running; for a project organization the
// assignment is admitted against its contract in that update. One assignment whose admission was refused ended
// the whole claim on every pass, so nothing else was claimed anywhere. This suite runs the migration, exactly as
// written, in an isolated PostgreSQL on claim functions that end with the two statements it changes, verbatim.
// Synthetic missions and assignments; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, migrationDir), 'utf8');
const migrationName = files.filter(file => read(file).includes('create or replace function public.mission_claim_refused(p_job uuid,p_reason text)')).at(-1);
const sql = migrationName ? read(migrationName) : '';
const HEAD = sql.match(/head:=\$old\$([\s\S]*?)\$old\$;/)?.[1] ?? '';
const TAIL = sql.match(/tail:=\$old\$([\s\S]*?)\$old\$;/)?.[1] ?? '';
let sequence = 100;
const id = () => '50000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');

// A claim function reduced to its order (oldest ready assignment of a running mission) and its two final statements.
const claimFunction = (signature, rest) => `
 create or replace function public.${signature} returns jsonb language plpgsql set search_path to 'public' as $function$
 declare j mission_assignments;m agent_missions;
 begin
  select a.* into j from mission_assignments a join agent_missions b on b.id=a.mission_id
   where b.status='running' and a.status in ('queued','waiting_external') and a.available_at<=now()
   order by a.created_at,a.job_key limit 1 for update of a skip locked;
  if not found then return null; end if;
  select * into m from agent_missions where id=j.mission_id for update;
${HEAD}lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '6 minutes',updated_at=clock_timestamp() where id=j.id${rest}
${TAIL}
 end $function$;`;
const EPOCH = claimFunction('claim_mission_work_release_epoch(p_release text,p_epoch bigint,p_deployment text)', '\n    returning * into j;\n   if not found then return null; end if;');
const LEGACY = claimFunction('claim_mission_work_release(p_release text)', ' returning * into j;');

test('the migration changes the two claim functions at their final statements only and no admission rule', () => {
  assert.ok(migrationName, 'the claim isolation migration exists');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.ok(HEAD.includes("update mission_assignments set status='running'") && TAIL.includes("return jsonb_build_object('job',to_jsonb(j)"), 'both statements are named exactly');
  assert.equal(sql.split('raise exception').length - 1, 1, 'a claim function that does not end with exactly those statements stops the migration');
  for (const signature of ['public.claim_mission_work_release_epoch(text,bigint,text)', 'public.claim_mission_work_release(text)'])
    assert.ok(sql.includes("'" + signature + "'"), signature + ' is changed');
  const grants = [...sql.matchAll(/^\s*grant\s+([^;]+);/gim)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.deepEqual(grants, ['execute on function public.mission_claim_refused(uuid,text) to service_role']);
  const writes = [...new Set([...sql.matchAll(/^\s*(insert into|update|delete from)\s+([a-z_.]+)/gim)].map(match => match[1].toLowerCase() + ' ' + match[2]))];
  assert.deepEqual(writes.sort(), ['insert into public.project_events', 'update public.mission_assignments']);
  const update = sql.match(/update public\.mission_assignments set[^;]+;/g);
  assert.equal(update.length, 1);
  assert.match(update[0], /^update public\.mission_assignments set available_at=clock_timestamp\(\)\+interval '5 minutes'\s+where id=p_job and status in \('queued','waiting_external'\) returning \* into j;$/,
    'a refused assignment keeps its status, attempts, lease, instruction and payload; only the time it is offered again changes');
  assert.doesNotMatch(sql, /create or replace function public\.project_smart|project_worker_contracts|project_worker_admissions|token_limit|max_assignments|deadline=/i,
    'no contract, admission, limit or deadline is created or changed');
});

test('a refused assignment is set aside and the claim continues; without the change it ends every claim', {timeout: 180000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'claim-isolation-pg-')), data = join(dir, 'data'), port = 55586;
  const run = (name, args) => {
    const result = spawnSync(join(bin, name), args, {encoding: 'utf8', timeout: 30000});
    assert.equal(result.status, 0, (result.stderr || result.error?.message || '') + (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : ''));
  };
  let started = false, client = null;
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    run('pg_ctl', ['-D', data, '-l', join(dir, 'log'), '-o', "-h 127.0.0.1 -k '' -p " + port, '-w', 'start']); started = true;
    client = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'postgres'});
    await client.connect();
    const one = async (text, values = []) => (await client.query(text, values)).rows[0];
    const value = async (text, values = []) => Object.values(await one(text, values))[0];
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create table agent_missions(id uuid primary key, project_id uuid, status text not null default 'running', created_at timestamptz not null default clock_timestamp());
      create table mission_assignments(id uuid primary key, mission_id uuid not null, role text not null default 'work', job_key text not null default 'work',
        status text not null default 'queued', attempts integer not null default 0, lease uuid, lease_until timestamptz, available_at timestamptz not null default now(),
        instruction text not null default 'Do the assigned work', payload jsonb not null default '{}',
        created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp());
      create table project_events(id uuid primary key default gen_random_uuid(), project_id uuid not null, event text not null, data jsonb not null default '{}', created_at timestamptz not null default clock_timestamp());
      create function public.benchmark_effective_mission_deadline(p_mission uuid) returns timestamptz language sql stable as $$ select now()+interval '1 hour' $$;
      -- The admission guard in miniature: an assignment listed here is refused when it is set running, with the listed reason.
      create table refusals(assignment_id uuid primary key, reason text not null, also_when_set_aside boolean not null default false);
      create function public.admission_guard() returns trigger language plpgsql as $function$
      declare r refusals; begin
       select * into r from refusals where assignment_id=new.id;
       if r.assignment_id is not null and new.status='running' and old.status is distinct from new.status then raise exception '%', r.reason; end if;
       if r.also_when_set_aside and new.available_at is distinct from old.available_at then raise exception 'This assignment cannot be changed'; end if;
       return new;
      end $function$;
      create trigger admission after update on mission_assignments for each row execute function public.admission_guard();
      grant usage on schema public to service_role;
      grant select,insert,update on agent_missions,mission_assignments,project_events,refusals to service_role;
    `);
    await client.query(EPOCH); await client.query(LEGACY);
    await client.query('grant execute on function public.claim_mission_work_release_epoch(text,bigint,text),public.claim_mission_work_release(text) to service_role');
    const mission = async (projectId = null) => { const m = id(); await client.query('insert into agent_missions(id,project_id) values($1,$2)', [m, projectId]); return m; };
    const job = async (missionId, refusal = null) => {
      const j = id(); await client.query('insert into mission_assignments(id,mission_id) values($1,$2)', [j, missionId]);
      if (refusal) await client.query('insert into refusals(assignment_id,reason) values($1,$2)', [j, refusal]);
      return j;
    };
    const row = assignmentId => one('select status,attempts,lease,instruction,payload,extract(epoch from available_at-clock_timestamp())::int wait from mission_assignments where id=$1', [assignmentId]);
    const events = async projectId => (await client.query("select data from project_events where project_id=$1 and event='assignment_admission_refused' order by created_at", [projectId])).rows.map(r => r.data);
    const claims = {
      epoch: async () => value("select public.claim_mission_work_release_epoch('release',1,'deployment') c"),
      legacy: async () => value("select public.claim_mission_work_release('release') c"),
    };
    const clear = () => client.query('reset role; truncate agent_missions,mission_assignments,project_events,refusals');

    // 1. The defect, on the unchanged functions: the refusal of the oldest assignment ends every claim.
    {
      const project = id(), stuck = await job(await mission(project), 'SMART authority changed or expired'), ready = await job(await mission());
      for (const claim of Object.values(claims)) for (let pass = 0; pass < 2; pass++)
        await assert.rejects(claim, /SMART authority changed or expired/, 'the refusal ends the whole claim, on every pass');
      assert.equal((await row(ready)).status, 'queued', 'the ready assignment of another mission is never claimed');
      assert.equal((await row(stuck)).attempts, 0);
      await clear();
    }

    // 2. A claim function that does not end with the two statements stops the migration and nothing is changed.
    {
      await client.query(LEGACY.replace("attempts=case when status='waiting_external' then attempts else attempts+1 end,", 'attempts=attempts+1,'));
      await assert.rejects(client.query(sql), /Unexpected claim statements in public\.claim_mission_work_release\(text\)/);
      await client.query('rollback');
      assert.equal(await value("select count(*)::int from pg_proc where proname='mission_claim_refused'"), 0, 'the migration is one transaction');
      assert.equal(await value("select position('exception when others' in pg_get_functiondef('public.claim_mission_work_release_epoch(text,bigint,text)'::regprocedure))"), 0);
      await client.query(LEGACY);
    }

    // 3. The migration, exactly as written. Applying it again changes nothing.
    await client.query(sql);
    const fingerprint = () => value("select md5(string_agg(pg_get_functiondef(p.oid),'' order by p.proname)) from pg_proc p where p.proname in ('claim_mission_work_release_epoch','claim_mission_work_release','mission_claim_refused')");
    const applied = await fingerprint();
    await client.query(sql);
    assert.equal(await fingerprint(), applied, 'applying the migration twice leaves the functions as they are');
    for (const role of ['anon', 'authenticated'])
      assert.equal(await value("select has_function_privilege($1,'public.mission_claim_refused(uuid,text)','execute')", [role]), false, role + ' cannot set assignments aside');
    assert.equal(await value("select has_function_privilege('service_role','public.mission_claim_refused(uuid,text)','execute')"), true);

    for (const [name, claim] of Object.entries(claims)) {
      // 4. The same state: the refused assignment is set aside for five minutes, unchanged, and the next one is claimed in the same call.
      await client.query('set role service_role');
      const project = id(), stuckMission = await mission(project), stuck = await job(stuckMission, 'SMART authority changed or expired'), ready = await job(await mission());
      const claimed = await claim();
      assert.equal(claimed?.job?.id, ready, name + ': the ready assignment is claimed although an older one was refused');
      assert.equal(claimed.job.status, 'running'); assert.equal(claimed.job.attempts, 1); assert.ok(claimed.job.lease); assert.ok(claimed.mission.deadline);
      const aside = await row(stuck);
      assert.deepEqual([aside.status, aside.attempts, aside.lease, aside.instruction], ['queued', 0, null, 'Do the assigned work'], name + ': the refused assignment is not admitted and not altered');
      assert.ok(aside.wait > 290 && aside.wait <= 300, name + ': it is offered again in five minutes, not earlier: ' + aside.wait);
      const recorded = await events(project);
      assert.equal(recorded.length, 1, name + ': the refusal is recorded for its project');
      assert.deepEqual([recorded[0].assignmentId, recorded[0].missionId, recorded[0].role, recorded[0].reason], [stuck, stuckMission, 'work', 'SMART authority changed or expired']);
      assert.equal(await claim(), null, name + ': nothing else is ready, and nothing is raised');

      // 5. Offered again: refused again, set aside again; the same refusal within the hour is not recorded twice, a different one is.
      await client.query('reset role'); await client.query('update mission_assignments set available_at=now() where id=$1', [stuck]); await client.query('set role service_role');
      assert.equal(await claim(), null);
      assert.ok((await row(stuck)).wait > 290, name + ': set aside again');
      assert.equal((await events(project)).length, 1, name + ': one record per refusal and hour');
      await client.query('reset role');
      await client.query("update refusals set reason='SMART assignment capacity exhausted' where assignment_id=$1", [stuck]);
      await client.query('update mission_assignments set available_at=now() where id=$1', [stuck]); await client.query('set role service_role');
      assert.equal(await claim(), null);
      assert.deepEqual((await events(project)).map(event => event.reason), ['SMART authority changed or expired', 'SMART assignment capacity exhausted']);
      await clear();

      // 6. Several refused assignments in front of a ready one, one of them without a project: all set aside, the ready one claimed.
      await client.query('set role service_role');
      const first = await job(await mission(id()), 'SMART assignment capacity exhausted'), second = await job(await mission(), 'Immediate manager SMART admission required before worker execution');
      const third = await job(await mission(id()), 'SMART authority changed or expired'), last = await job(await mission());
      assert.equal((await claim())?.job?.id, last, name + ': every refused assignment in front is passed in one call');
      for (const refused of [first, second, third]) assert.ok((await row(refused)).wait > 290);
      assert.equal(await value("select count(*)::int from project_events where event='assignment_admission_refused'"), 2, name + ': an assignment without a project has no project record');
      await clear();

      // 7. An assignment that cannot even be set aside ends this claim without raising, and without an endless loop.
      const locked = await job(await mission(id()), 'SMART authority changed or expired');
      await client.query('update refusals set also_when_set_aside=true where assignment_id=$1', [locked]);
      await client.query('set role service_role');
      assert.equal(await claim(), null, name + ': no error and no loop');
      assert.equal((await row(locked)).wait <= 0, true, name + ': it was not set aside');
      await clear();

      // 8. The ordinary claim is unchanged: oldest first, one assignment per call.
      await client.query('set role service_role');
      const a = await job(await mission(id())), b = await job(await mission());
      assert.equal((await claim())?.job?.id, a); assert.equal((await claim())?.job?.id, b); assert.equal(await claim(), null);
      assert.equal(await value("select count(*)::int from project_events"), 0);
      await clear();
    }
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
