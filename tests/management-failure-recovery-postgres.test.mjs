import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// One refused provider request stopped a project whose work had just been approved: the scheduler counted
// every failed management session of a manager since scope approval, so two failures from weeks earlier left
// the next failure without its retry, and nothing returned the blocked project to work. This suite runs the
// recovery migration, exactly as written, in an isolated PostgreSQL that holds the few objects it touches.
// The scheduler here is a miniature that carries the two clauses the migration changes, verbatim, so the
// in-place change is exercised for real. Coverage is the real developer_standing_authorization, taken from
// its migration. Synthetic owners, projects and missions; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, migrationDir), 'utf8');
const migrationName = files.filter(file => read(file).includes('create or replace function public.project_standing_resume(p_project uuid)')).at(-1);
const sql = migrationName ? read(migrationName) : '';
const standingName = files.filter(file => read(file).includes('create table if not exists public.developer_standing_authorizations')).at(-1);
const coverage = (() => {
  const text = read(standingName), start = text.indexOf('create or replace function public.developer_standing_authorization(p_owner uuid,p_project uuid)');
  return text.slice(start, text.indexOf('$function$;', start) + '$function$;'.length);
})();
const RETRY_CLAUSE = "project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and (case when project_provider_mode(p.id) then";
const LIMIT_CLAUSE = " if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions then return jsonb_build_object('blocked','Approved project mission limit reached');end if;";
const BLOCKED = 'Project management cannot achieve its objective within bounded retry authority';
const owner = '30000000-0000-4000-8000-000000000001', stranger = '30000000-0000-4000-8000-000000000002';
const actor = '30000000-0000-4000-8000-000000000003', chat = '30000000-0000-4000-8000-000000000004';
let sequence = 100;
const id = () => '30000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');

test('the migration changes two scheduler clauses and grants the server four functions, nothing else', () => {
  assert.ok(migrationName, 'a migration defines the standing resume');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.ok(sql.includes('$old$' + RETRY_CLAUSE + '$old$'), 'the retry bound is changed at its exact clause');
  assert.ok(sql.includes('$old$' + LIMIT_CLAUSE + '$old$'), 'the mission count is changed at its exact clause');
  assert.equal(sql.split('raise exception').length - 1, 2, 'a scheduler without exactly one of each clause is left unchanged');
  const grants = [...sql.matchAll(/^\s*grant\s+([^;]+);/gim)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.deepEqual(grants.sort(), [
    'execute on function public.project_management_failures_since(uuid,uuid) to service_role',
    'execute on function public.project_standing_authorization(uuid) to service_role',
    'execute on function public.project_standing_resume(uuid) to service_role',
    'execute on function public.project_standing_resume_due() to service_role',
  ]);
  const writes = [...sql.matchAll(/^\s*(insert into|update|delete from)\s+([a-z_.]+)/gim)].map(match => match[1].toLowerCase() + ' ' + match[2]);
  assert.deepEqual(writes.sort(), ['insert into public.project_events', 'update public.work_projects'], 'the resume records an event and returns the project to running; it writes nothing else');
  const update = sql.slice(sql.indexOf('update public.work_projects set'), sql.indexOf(';', sql.indexOf('update public.work_projects set')));
  assert.equal(update.replace(/\s+/g, ' '), "update public.work_projects set status='running',failures=0,lease=null,lease_until=null,detail=note,updated_at=now() where id=p.id",
    'no allowance, limit, deadline or authority of the project is changed');
  assert.doesNotMatch(sql, /developer_standing_authorizations\s*(\(|set)/i, 'no standing authorization is created or changed here');
});

test('a failed management session keeps its retry, and a covered project returns to work by itself', {timeout: 120000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'management-recovery-pg-')), data = join(dir, 'data'), port = 55583;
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
    // Only what the migration touches. The scheduler holds the two real clauses verbatim around the real decision.
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create table work_projects(id uuid primary key, actor_id uuid, chat_id uuid, status text not null default 'running', organization_version integer not null default 1,
        phase text not null default 'development', active_mission_id uuid, lease uuid, lease_until timestamptz, deadline timestamptz not null default now()+interval '2 days',
        detail text, failures integer not null default 0, max_missions integer not null default 65, token_allowance integer not null default 600000,
        created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp());
      create table agent_missions(id uuid primary key, project_id uuid, project_kind text not null, status text not null, detail text, project_evidence jsonb,
        created_at timestamptz not null default clock_timestamp());
      create table project_organization_nodes(id uuid primary key, project_id uuid not null, parent_id uuid, status text not null default 'active',
        decision_needed boolean not null default false, deadline timestamptz not null default now()+interval '2 days');
      create table project_events(id uuid primary key default gen_random_uuid(), project_id uuid not null, event text not null, data jsonb not null default '{}', created_at timestamptz not null default clock_timestamp());
      create table published(project_id uuid, text text);
      create function public.project_publish(p_id uuid,p_text text) returns void language sql as $$ insert into published values(p_id,p_text) $$;
      create function public.project_provider_mode(p_project uuid) returns boolean language sql stable as $$ select false $$;
      create function public.project_management_context_preparation_failed(p_mission uuid) returns boolean language sql stable as
       $$ select exists(select 1 from agent_missions where id=p_mission and detail='evidence exceeds bounded context') $$;
      create table standalone_owner_bindings(owner_id uuid, actor_id uuid, chat_id uuid);
      create function public.standalone_verify_scope(p_owner uuid,p_actor uuid,p_chat uuid) returns boolean language sql stable security definer as
       $$ select exists(select 1 from standalone_owner_bindings b where b.owner_id=p_owner and b.actor_id=p_actor and b.chat_id=p_chat) $$;
      create table developer_standing_authorizations(id uuid primary key default gen_random_uuid(), owner_id uuid not null, project_id uuid,
        granted_at timestamptz not null default clock_timestamp(), revoked_at timestamptz);
      ${coverage}
      create function public.project_org_schedule_hierarchy(p_project uuid,p_lease uuid) returns jsonb language plpgsql security definer set search_path to 'public' as $function$
      declare p work_projects; n project_organization_nodes; begin
       select * into p from work_projects where id=p_project and lease=p_lease and p_lease is not null and lease_until>now() and status='running' and deadline>now();
       if p.id is null then raise exception 'Project lease required';end if;
       if exists(select 1 from agent_missions where id=p.active_mission_id and project_kind='management') then
       if exists(select 1 from agent_missions where id=p.active_mission_id and status in ('blocked','stopped')) then
       select * into n from project_organization_nodes where id=(select (project_evidence->>'organizationNodeId')::uuid from agent_missions where id=p.active_mission_id);
       if (select count(*) from agent_missions where project_id=p.id and project_kind='management' and ${RETRY_CLAUSE} true else true end))>=2 then
       if n.parent_id is null then return jsonb_build_object('blocked','${BLOCKED}');end if;
       else update project_organization_nodes set decision_needed=true where id=n.id;end if;
       update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
       end if;return jsonb_build_object('waiting',true);end if;
      ${LIMIT_CLAUSE}
       return jsonb_build_object('scheduled',true);
      end $function$;
      insert into standalone_owner_bindings values('${owner}','${actor}','${chat}');
    `);
    const scheduler = () => value("select md5(pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure))");

    // A project whose manager failed twice long ago, then completed four sessions, then fails once more.
    const project = async (options = {}) => {
      const p = id(), node = id(), development = id();
      await client.query('insert into work_projects(id,actor_id,chat_id,created_at,organization_version,max_missions) values($1,$2,$3,now()-make_interval(days=>$4),$5,$6)',
        [p, options.actor ?? actor, options.chat ?? chat, options.ageDays ?? 30, options.organizationVersion ?? 1, options.maxMissions ?? 65]);
      await client.query('insert into project_organization_nodes(id,project_id,parent_id) values($1,$2,$3)', [node, p, options.parent ?? null]);
      await client.query("insert into agent_missions(id,project_id,project_kind,status,created_at) values($1,$2,'development','completed',now()-interval '20 days')", [development, p]);
      return {p, node, development};
    };
    const session = async (target, status, minutesAgo, detail = null) => {
      const m = id();
      await client.query(`insert into agent_missions(id,project_id,project_kind,status,detail,project_evidence,created_at)
        values($1,$2,'management',$3,$4,$5,clock_timestamp()-make_interval(secs=>$6))`,
        [m, target.p, status, detail, {organizationNodeId: target.node, previousMissionId: target.development}, minutesAgo * 60]);
      return m;
    };
    const history = async target => {
      for (const minutes of [20000, 19000]) await session(target, 'blocked', minutes, 'An old failure');
      for (const minutes of [9000, 8999, 8998, 8997]) await session(target, 'completed', minutes);
    };
    const activate = (target, mission) => client.query("update work_projects set active_mission_id=$2,status='running' where id=$1", [target.p, mission]);
    const tick = async target => {
      const lease = await value("update work_projects set lease=gen_random_uuid(),lease_until=now()+interval '2 minutes' where id=$1 returning lease", [target.p]);
      return value('select public.project_org_schedule_hierarchy($1,$2) r', [target.p, lease]);
    };
    const block = (target, minutesAgo, detail = BLOCKED) => client.query(`with stopped as (update work_projects set status='blocked',lease=null,lease_until=null,detail=$3,failures=3,
        updated_at=clock_timestamp()-make_interval(secs=>$2) where id=$1 returning id)
      insert into project_events(project_id,event,data,created_at) select id,'block',jsonb_build_object('detail',$3::text),clock_timestamp()-make_interval(secs=>$2) from stopped`,
      [target.p, minutesAgo * 60, detail]);
    // Time passes: every block of the project is that much older.
    const later = (target, minutes) => client.query("update project_events set created_at=created_at-make_interval(secs=>$2) where project_id=$1 and event='block'", [target.p, minutes * 60]);
    const state = async target => one('select status,active_mission_id,lease,lease_until,detail,failures,max_missions,token_allowance,deadline from work_projects where id=$1', [target.p]);
    const resume = async target => value('select public.project_standing_resume($1) r', [target.p]);
    const grant = async (who, projectId, daysAgo = 0) => value(
      'insert into developer_standing_authorizations(owner_id,project_id,granted_at) values($1,$2,clock_timestamp()-make_interval(days=>$3)) returning id', [who, projectId, daysAgo]);

    // BEFORE: the third failure since scope approval blocks the project at once, although four sessions completed in between.
    const before = await project(); await history(before);
    await activate(before, await session(before, 'blocked', 1, 'A refused provider request'));
    assert.deepEqual(await tick(before), {blocked: BLOCKED}, 'the defect: old failures leave the next failure without a retry');

    const original = await scheduler();
    await client.query(sql);
    const patched = await scheduler();
    assert.notEqual(patched, original);
    await client.query(sql); // re-runnable: a scheduler that carries the change is left as it is
    assert.equal(await scheduler(), patched);
    const body = await value("select pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure)");
    assert.equal(body.split('public.project_management_failures_since(p.id,n.id)').length - 1, 1);
    assert.equal(body.split('public.project_standing_authorization(p.id) is null').length - 1, 1);

    // AFTER: failures count only since the manager's latest completed session.
    assert.deepEqual(await tick(before), {waiting: true}, 'the same state now gets its retry');
    assert.equal(await value('select decision_needed from project_organization_nodes where id=$1', [before.node]), true);
    assert.equal((await state(before)).active_mission_id, before.development, 'the project returns to the mission the manager decides about');
    await activate(before, await session(before, 'blocked', 0, 'A second refused request'));
    assert.deepEqual(await tick(before), {blocked: BLOCKED}, 'two consecutive failures still reach the bound');
    await session(before, 'completed', 0);
    await activate(before, await session(before, 'stopped', 0, 'A later failure'));
    assert.deepEqual(await tick(before), {waiting: true}, 'a completed session in between gives the next failure its retry again');

    // Coverage: the owner is whoever is bound to the project's conversation; the rule is developer_standing_authorization.
    const covered = await project(); await history(covered);
    const cover = id => value('select public.project_standing_authorization($1) id', [id]);
    assert.equal(await cover(covered.p), null);
    const strangerGrant = await grant(stranger, covered.p);
    assert.equal(await cover(covered.p), null, 'an authorization of someone who does not own the project covers nothing');
    const general = await grant(owner, null, 10);
    assert.equal(await cover(covered.p), null, 'a general authorization does not reach a project that already existed');
    const recent = await project({ageDays: 1});
    assert.equal(await cover(recent.p), general, 'a general authorization covers a project created after it');
    const elsewhere = await project({ageDays: 1, chat: id()});
    assert.equal(await cover(elsewhere.p), null, 'the owner must be bound to this project\'s conversation');
    const named = await grant(owner, covered.p);
    assert.equal(await cover(covered.p), named);
    assert.equal(await cover(id()), null);

    // The mission count is recorded and counted; it stops only a project without a standing authorization.
    const full = async target => { await client.query('update work_projects set max_missions=(select count(*) from agent_missions where project_id=$1) where id=$1', [target.p]); await activate(target, target.development); };
    await full(covered);
    assert.deepEqual(await tick(covered), {scheduled: true});
    assert.equal((await state(covered)).max_missions, Number(await value('select count(*) from agent_missions where project_id=$1', [covered.p])), 'the recorded limit itself is unchanged');
    const uncovered = await project(); await history(uncovered); await full(uncovered);
    assert.deepEqual(await tick(uncovered), {blocked: 'Approved project mission limit reached'});

    // The standing resume applies to exactly one state: a covered project blocked by a management session without a decision.
    const failed = await session(covered, 'blocked', 30, 'No eligible model request fits the remaining mission allowance.');
    await activate(covered, failed);
    assert.equal(await resume(covered), null, 'a running project is not touched');
    await block(covered, 3);
    const waiting = await resume(covered);
    assert.equal(waiting.waiting, true); assert.equal(waiting.round, 1);
    const blockedAt = await value("select max(created_at) from project_events where project_id=$1 and event='block'", [covered.p]);
    assert.equal(new Date(waiting.until).getTime() - new Date(blockedAt).getTime(), 5 * 60000, 'the first round waits five minutes from the block');
    assert.equal((await state(covered)).status, 'blocked');
    await later(covered, 3);
    for (const [change, restore, why] of [
      ["update agent_missions set status='running' where id=$1", "update agent_missions set status='blocked' where id=$1", 'a session that is still running'],
      ["update agent_missions set project_kind='development' where id=$1", "update agent_missions set project_kind='management' where id=$1", 'a block that is not a management failure'],
      ["update agent_missions set detail='evidence exceeds bounded context' where id=$1", "update agent_missions set detail='No eligible model request fits.' where id=$1", 'evidence that cannot fit: a retry cannot change it'],
      ["update agent_missions set project_evidence=project_evidence-'organizationNodeId' where id=$1", `update agent_missions set project_evidence=project_evidence||jsonb_build_object('organizationNodeId','${covered.node}') where id=$1`, 'a session without its manager'],
    ]) {
      await client.query(change, [failed]);
      assert.equal(await resume(covered), null, why);
      await client.query(restore, [failed]);
    }
    for (const [change, restore, why] of [
      ["update project_organization_nodes set status='closed' where id=$1", "update project_organization_nodes set status='active' where id=$1", 'a manager that is no longer active'],
      ["update project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", "update project_organization_nodes set deadline=now()+interval '2 days' where id=$1", 'a manager past its deadline'],
    ]) {
      await client.query(change, [covered.node]);
      assert.equal(await resume(covered), null, why);
      await client.query(restore, [covered.node]);
    }
    for (const [change, restore, why] of [
      ["update work_projects set deadline=now()-interval '1 minute' where id=$1", "update work_projects set deadline=now()+interval '2 days' where id=$1", 'a project past its deadline'],
      ["update work_projects set organization_version=0 where id=$1", "update work_projects set organization_version=1 where id=$1", 'a project without an organization'],
      ["update work_projects set status='paused' where id=$1", "update work_projects set status='blocked' where id=$1", 'a project its owner paused'],
    ]) {
      await client.query(change, [covered.p]);
      assert.equal(await resume(covered), null, why);
      await client.query(restore, [covered.p]);
    }
    await client.query('update developer_standing_authorizations set revoked_at=clock_timestamp() where id=$1', [named]);
    assert.equal(await resume(covered), null, 'a revoked authorization resumes nothing');
    assert.deepEqual((await one('select public.project_standing_resume_due() r')).r, {resumed: []});
    assert.equal((await state(covered)).status, 'blocked');
    assert.equal(Number(await value("select count(*) from project_events where event='standing_management_retry'")), 0);
    const renewed = await grant(owner, covered.p);
    const limits = await state(covered);

    // The resume itself, called as the server calls it.
    await client.query('set role service_role');
    const due = (await one('select public.project_standing_resume_due() r')).r;
    await client.query('reset role');
    assert.deepEqual(due, {resumed: [{resumed: true, projectId: covered.p, managerId: covered.node, round: 1, standingAuthorizationId: renewed}]});
    const running = await state(covered);
    assert.equal(running.status, 'running'); assert.equal(running.failures, 0); assert.equal(running.lease, null); assert.equal(running.lease_until, null);
    assert.equal(running.active_mission_id, failed, 'the scheduler, not the resume, decides what happens to the failed session');
    assert.match(running.detail, /retried on the owner's standing authorization/);
    for (const key of ['max_missions', 'token_allowance']) assert.equal(running[key], limits[key], key + ' is unchanged');
    assert.equal(new Date(running.deadline).getTime(), new Date(limits.deadline).getTime());
    const recorded = await one("select data from project_events where project_id=$1 and event='standing_management_retry'", [covered.p]);
    assert.equal(recorded.data.round, 1); assert.equal(recorded.data.managerId, covered.node); assert.equal(recorded.data.missionId, failed);
    assert.equal(recorded.data.standingAuthorizationId, renewed); assert.equal(recorded.data.blockedDetail, BLOCKED);
    assert.deepEqual((await client.query('select text from published where project_id=$1', [covered.p])).rows.map(row => row.text), [running.detail], 'the project conversation is told once');
    assert.equal(await resume(covered), null, 'a project that is running again is not resumed twice');

    // The scheduler retries inside the same bound: one retry per failure, two consecutive failures block again.
    assert.deepEqual(await tick(covered), {waiting: true}, 'the failure before the resume no longer counts');
    assert.equal((await state(covered)).active_mission_id, covered.development);
    const second = await session(covered, 'blocked', 0, 'Failed again'); await activate(covered, second);
    assert.deepEqual(await tick(covered), {waiting: true}, 'first failure of the round: one retry');
    const third = await session(covered, 'blocked', 0, 'Failed a third time'); await activate(covered, third);
    assert.deepEqual(await tick(covered), {blocked: BLOCKED}, 'second consecutive failure of the round: the bound holds');

    // Every round waits twice as long as the one before, up to an hour, counted from its own block.
    const delay = async rounds => {
      await client.query("delete from project_events where project_id=$1 and event='standing_management_retry'", [covered.p]);
      for (let n = 0; n < rounds; n++) await client.query("insert into project_events(project_id,event,data) values($1,'standing_management_retry',$2)", [covered.p, {managerId: covered.node, round: n + 1}]);
      await block(covered, 0);
      const answer = await resume(covered), at = await value("select max(created_at) from project_events where project_id=$1 and event='block'", [covered.p]);
      assert.equal(answer.waiting, true); assert.equal(answer.round, rounds + 1);
      return (new Date(answer.until).getTime() - new Date(at).getTime()) / 60000;
    };
    assert.deepEqual([await delay(0), await delay(1), await delay(2), await delay(3), await delay(4), await delay(5), await delay(12), await delay(40)], [5, 10, 20, 40, 60, 60, 60, 60]);
    // A round of another manager does not lengthen this one's delay; a completed session starts the count again.
    await client.query("insert into project_events(project_id,event,data) values($1,'standing_management_retry',$2)", [covered.p, {managerId: id(), round: 9}]);
    await block(covered, 0);
    assert.equal((await resume(covered)).round, 41);
    await session(covered, 'completed', 0);
    await activate(covered, await session(covered, 'blocked', 0, 'A failure after a completed session')); await block(covered, 0); await later(covered, 6);
    const again = await resume(covered);
    assert.equal(again.resumed, true); assert.equal(again.round, 1, 'rounds are counted since the manager last completed a session');

    // Only the server may call these functions.
    for (const [role, expected] of [['service_role', true], ['authenticated', false], ['anon', false]])
      for (const signature of ['public.project_standing_resume(uuid)', 'public.project_standing_resume_due()', 'public.project_standing_authorization(uuid)', 'public.project_management_failures_since(uuid,uuid)'])
        assert.equal(await value('select has_function_privilege($1,$2,$3)', [role, signature, 'execute']), expected, role + ' ' + signature);
    assert.equal(strangerGrant !== null, true);
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
