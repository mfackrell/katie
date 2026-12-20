import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// A project that had passed implementation and deployed acceptance stopped in its final assessment, and four
// states it met there had no way back: a management session whose evidence did not fit, a lifecycle mission
// whose window ran out while the project was stopped, a call whose provider outcome stayed unknown, and the
// rule that ends a project as 'failed' on the second identical coordination error. This suite runs the recovery
// migration, exactly as written, on top of the migration it extends, in an isolated PostgreSQL that holds the
// few objects both touch. Synthetic owners, projects and missions; no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, migrationDir), 'utf8');
const baseName = files.filter(file => read(file).includes('create or replace function public.project_standing_resume(p_project uuid)')).at(-1);
const migrationName = files.filter(file => read(file).includes('create or replace function public.project_standing_resume(p_project uuid,p_evidence jsonb default null)')).at(-1);
const sql = migrationName ? read(migrationName) : '';
const standingName = files.filter(file => read(file).includes('create table if not exists public.developer_standing_authorizations')).at(-1);
const coverage = (() => {
  const text = read(standingName), start = text.indexOf('create or replace function public.developer_standing_authorization(p_owner uuid,p_project uuid)');
  return text.slice(start, text.indexOf('$function$;', start) + '$function$;'.length);
})();
const RETRY_CLAUSE = "project_evidence->>'organizationNodeId'=n.id::text and status in ('blocked','stopped') and (case when project_provider_mode(p.id) then";
const LIMIT_CLAUSE = " if (select count(*) from agent_missions where project_id=p.id)>=p.max_missions then return jsonb_build_object('blocked','Approved project mission limit reached');end if;";
const ERROR_CLAUSE = "if p.repeated_errors>=1 then terminal_failure:=true;action:='block';end if;";
const BOUND = 'Project management cannot achieve its objective within bounded retry authority';
const EVIDENCE = 'Management evidence could not be prepared within its existing input limit. Saved work and unused inference authority are preserved.';
const USAGE = 'Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.';
const USAGE_CLAUSE = " update work_projects set status='blocked',detail='" + USAGE + "' where id=pid;";
const WATCHDOG = "No new completed artifact or external execution transition for 00:45:00 in assessment. Work is blocked; saved results and charges are retained.";
const COORDINATION = 'Project coordination error: Error; Closure evidence or financial position changed';
const EXPIRED = 'Mission deadline reached. Inspect partial results; no new work will start.';
const owner = '40000000-0000-4000-8000-000000000001', actor = '40000000-0000-4000-8000-000000000003', chat = '40000000-0000-4000-8000-000000000004';
let sequence = 100;
const id = () => '40000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');

test('the migration names every stop it resumes and changes no allowance, ceiling, approval or project deadline', () => {
  assert.ok(baseName && migrationName && migrationName > baseName, 'the recovery migration follows the one it extends');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.ok(sql.includes('$old$' + ERROR_CLAUSE + '$old$'), 'the repeated-error rule is changed at its exact clause');
  assert.ok(sql.includes('$old$' + USAGE_CLAUSE + '$old$'), 'the usage stop is changed at its exact statement');
  assert.ok(sql.includes("$new$||anchor);"), 'and that statement itself is kept: when the stop is set, and what it stops, is unchanged');
  assert.equal(sql.split('raise exception').length - 1, 2, 'a function without exactly its clause is left unchanged and the migration stops');
  const grants = [...sql.matchAll(/^\s*grant\s+([^;]+);/gim)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.deepEqual(grants.sort(), [
    'execute on function public.project_restore_mission_window(uuid,uuid,timestamptz) to service_role',
    'execute on function public.project_settle_unknown_calls(uuid) to service_role',
    'execute on function public.project_standing_resume(uuid,jsonb) to service_role',
    'execute on function public.project_standing_resume_due() to service_role',
  ]);
  assert.ok(sql.includes('drop function if exists public.project_standing_resume(uuid);'), 'the one-argument resume is removed, so a call by name is never ambiguous');
  const writes = [...new Set([...sql.matchAll(/^\s*(insert into|update|delete from)\s+([a-z_.]+)/gim)].map(match => match[1].toLowerCase() + ' ' + match[2]))];
  assert.deepEqual(writes.sort(), ['insert into public.project_events', 'update public.agent_missions', 'update public.mission_calls',
    'update public.project_organization_nodes', 'update public.work_projects']);
  assert.match(sql, /\$new\$ insert into project_events\(project_id,event,data\) select stopped\.id,'usage_stop',/, 'the usage stop gains a record and nothing else');
  for (const update of sql.match(/update public\.work_projects set[^;]+;/g))
    assert.doesNotMatch(update, /token_allowance|max_missions|max_cycles|deadline=|ceiling|approved_hash|approval_hash|spec=/, 'no allowance, limit, deadline or scope of the project is changed: ' + update);
  for (const update of sql.match(/update public\.agent_missions set[^;]+;/g))
    assert.doesNotMatch(update, /token_allowance|reserved_tokens=|max_calls|max_minutes/, 'no mission allowance or reservation is changed: ' + update);
  assert.doesNotMatch(sql, /developer_standing_authorizations\s*(\(|set)|project_organization_authority\s+set|benchmark_[a-z_]+\s+set|insert into public\.benchmark|approvals/i,
    'no standing authorization, ceiling, ledger row or approval is created or changed');
  for (const kind of ['management_retry_bound', 'management_evidence', 'coordination_error', 'no_progress', 'usage_over_reservation'])
    assert.ok(sql.includes("kind:='" + kind + "'"), kind + ' is a named stop');
  assert.match(sql, /if kind is null then return null; end if;/, 'a stop that is not named is not resumed');
});

test('named stops return a covered project to work; unknown stops, uncovered projects and unmeasured evidence change nothing', {timeout: 180000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'standing-recovery-pg-')), data = join(dir, 'data'), port = 55584;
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
    // Only what the two migrations touch. The scheduler and the finish function are miniatures that carry the
    // clauses the migrations change, verbatim, so both in-place changes are exercised for real.
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create table work_projects(id uuid primary key, actor_id uuid, chat_id uuid, status text not null default 'running', organization_version integer not null default 1,
        phase text not null default 'assessment', active_mission_id uuid, lease uuid, lease_until timestamptz, deadline timestamptz not null default now()+interval '2 days',
        detail text, failures integer not null default 0, max_missions integer not null default 65, token_allowance integer not null default 600000,
        progress_signature text, progress_since timestamptz, error_signature text, repeated_errors integer not null default 0,
        created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp());
      create table agent_missions(id uuid primary key, project_id uuid, project_kind text not null, status text not null, detail text, project_evidence jsonb,
        deadline timestamptz, actual_tokens integer not null default 0, reserved_tokens integer not null default 0,
        created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp());
      create table mission_assignments(id uuid primary key, mission_id uuid not null, role text not null default 'work', status text not null default 'queued');
      create table mission_calls(id uuid primary key, job_id uuid not null, model text not null default 'provider:model', status text not null, reserved_tokens integer not null,
        actual_tokens integer, provider_receipt jsonb, organization_exposure_microusd numeric, created_at timestamptz not null default clock_timestamp());
      create table benchmark_budget_accounts(id uuid primary key, developer_project_id uuid);
      create table benchmark_budget_calls(id uuid primary key default gen_random_uuid(), account_id uuid, request_key text, legacy_mission_call_id uuid);
      create table benchmark_dollar_exposures(call_id uuid, exposure_microusd numeric);
      create table project_organization_authority(project_id uuid primary key, ceiling_microusd numeric not null);
      create table project_organization_nodes(id uuid primary key, project_id uuid not null, parent_id uuid, status text not null default 'active',
        decision_needed boolean not null default false, deadline timestamptz not null default now()+interval '2 days');
      create table project_events(id uuid primary key default gen_random_uuid(), project_id uuid not null, event text not null, data jsonb not null default '{}', created_at timestamptz not null default clock_timestamp());
      create table published(project_id uuid, text text);
      create function public.project_publish(p_id uuid,p_text text) returns void language sql as $$ insert into published values(p_id,p_text) $$;
      create function public.project_provider_mode(p_project uuid) returns boolean language sql stable as $$ select false $$;
      create function public.project_management_context_preparation_failed(p_mission uuid) returns boolean language sql stable as
       $$ select exists(select 1 from agent_missions where id=p_mission and status='blocked' and detail='evidence exceeds bounded context') $$;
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
       if project_management_context_preparation_failed(p.active_mission_id) then return jsonb_build_object('blocked','${EVIDENCE}');end if;
       select * into n from project_organization_nodes where id=(select (project_evidence->>'organizationNodeId')::uuid from agent_missions where id=p.active_mission_id);
       if (select count(*) from agent_missions where project_id=p.id and project_kind='management' and ${RETRY_CLAUSE} true else true end))>=2 then
       if n.parent_id is null then return jsonb_build_object('blocked','${BOUND}');end if;
       else update project_organization_nodes set decision_needed=true where id=n.id;end if;
       update work_projects set active_mission_id=(select (project_evidence->>'previousMissionId')::uuid from agent_missions where id=p.active_mission_id) where id=p.id;
       end if;return jsonb_build_object('waiting',true);end if;
      ${LIMIT_CLAUSE}
       return jsonb_build_object('scheduled',true);
      end $function$;
      create function public.finish_work_project(p_id uuid,p_lease uuid,p_action text,p_data jsonb default '{}'::jsonb) returns boolean language plpgsql security definer set search_path to 'public' as $function$
      declare p work_projects; action text:=p_action; payload jsonb:=p_data; terminal_failure boolean:=false; signature text:='unchanged';
      begin
       select * into p from work_projects where id=p_id for update;
       if p.progress_signature is distinct from signature or p.progress_since is null then
        update work_projects set progress_signature=signature,progress_since=now(),error_signature=null,repeated_errors=0 where id=p.id;
       end if;
       if action='error' then
        if p.error_signature=md5(coalesce(payload->>'detail','')) and p.progress_signature=signature then
         update work_projects set repeated_errors=repeated_errors+1 where id=p.id;
         ${ERROR_CLAUSE}
        else update work_projects set error_signature=md5(coalesce(payload->>'detail','')),repeated_errors=1 where id=p.id;end if;
       end if;
       if action='block' then update work_projects set status='blocked',detail=payload->>'detail' where id=p.id;
       elsif action='error' then update work_projects set failures=failures+1,detail=payload->>'detail' where id=p.id;end if;
       insert into project_events(project_id,event,data) values(p.id,action,payload);
       if terminal_failure then update work_projects set status='failed' where id=p.id;end if;
       update work_projects set lease=null,lease_until=null where id=p.id;
       return true;
      end $function$;
      -- The settlement of a call in miniature, with the statement the migration changes, verbatim.
      create function public.project_org_call_settlement() returns trigger language plpgsql security definer set search_path to 'public' as $function$
      declare pid uuid;total numeric;begin
       select m.project_id into pid from mission_assignments j join agent_missions m on m.id=j.mission_id where j.id=new.job_id;
       select coalesce(sum(c.organization_exposure_microusd),0) into total from mission_calls c join mission_assignments j on j.id=c.job_id join agent_missions m on m.id=j.mission_id where m.project_id=pid and c.id<>new.id;
       total:=total+coalesce(new.organization_exposure_microusd,0);
       if total>(select ceiling_microusd from project_organization_authority where project_id=pid) or new.actual_tokens>new.reserved_tokens then
${USAGE_CLAUSE}
       end if;return new;
      end $function$;
      create trigger project_org_call_settle before update on mission_calls for each row execute function public.project_org_call_settlement();
      insert into standalone_owner_bindings values('${owner}','${actor}','${chat}');
    `);
    await client.query(read(baseName));
    const finishBefore = await value("select md5(pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure))");
    await client.query(sql);
    const definition = name => value('select pg_get_functiondef($1::regprocedure)', [name]);
    assert.notEqual(await value("select md5(pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure))"), finishBefore);
    assert.ok((await definition('public.finish_work_project(uuid,uuid,text,jsonb)')).includes("if p.repeated_errors>=1 then terminal_failure:=public.project_standing_authorization(p.id) is null;action:='block';end if;"));
    const finishAfter = await value("select md5(pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure))");
    await client.query(sql);
    assert.equal(await value("select md5(pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure))"), finishAfter, 'applying the migration again changes nothing');
    assert.equal(await value("select count(*)::int from pg_proc where proname='project_standing_resume'"), 1, 'one resume function, callable by name');

    // ---- fixtures -------------------------------------------------------------------------------------------
    const project = async (options = {}) => {
      const p = id(), node = id(), lifecycle = id();
      await client.query(`insert into work_projects(id,actor_id,chat_id,organization_version,deadline,progress_signature,progress_since)
        values($1,$2,$3,$4,now()+make_interval(mins=>$5),'old',now()-interval '3 hours')`,
        [p, options.actor ?? actor, options.chat ?? chat, options.organizationVersion ?? 1, Math.round((options.deadlineHours ?? 48) * 60)]);
      await client.query('insert into project_organization_nodes(id,project_id) values($1,$2)', [node, p]);
      // The lifecycle mission that waits for the manager: created two hours before its deadline.
      await client.query(`insert into agent_missions(id,project_id,project_kind,status,detail,deadline) values($1,$2,'assessment',$3,$4,now()+make_interval(mins=>$5))`,
        [lifecycle, p, options.lifecycleStatus ?? 'running', options.lifecycleDetail ?? null, options.lifecycleMinutes ?? 90]);
      await client.query("insert into mission_assignments(id,mission_id,role,status) values($1,$2,'plan','queued')", [id(), lifecycle]);
      await client.query('insert into project_organization_authority values($1,$2)', [p, options.ceiling ?? 1000000]);
      return {p, node, lifecycle};
    };
    const session = async (target, status, detail = null, minutesAgo = 30) => {
      const m = id(), job = id();
      await client.query(`insert into agent_missions(id,project_id,project_kind,status,detail,project_evidence,created_at)
        values($1,$2,'management',$3,$4,$5,clock_timestamp()-make_interval(mins=>$6))`,
        [m, target.p, status, detail, {organizationNodeId: target.node, previousMissionId: target.lifecycle}, minutesAgo]);
      await client.query("insert into mission_assignments(id,mission_id,role,status) values($1,$2,'work',$3)", [job, m, status === 'completed' ? 'completed' : 'failed']);
      return {m, job};
    };
    const stop = (target, detail, minutesAgo, options = {}) => client.query(`with stopped as (update work_projects set status='blocked',lease=null,lease_until=null,detail=$3,failures=3,
        active_mission_id=coalesce($4,active_mission_id),updated_at=clock_timestamp()-make_interval(mins=>$2) where id=$1 returning id)
      insert into project_events(project_id,event,data,created_at) select id,$5,jsonb_build_object('detail',$3::text),clock_timestamp()-make_interval(mins=>$2) from stopped where $5::text is not null`,
      [target.p, minutesAgo, detail, options.active ?? null, 'event' in options ? options.event : 'block']);
    const cover = (target, grantOwner = owner) => client.query('insert into developer_standing_authorizations(owner_id,project_id) values($1,$2)', [grantOwner, target.p]);
    const resume = (target, evidence = null) => value('select public.project_standing_resume($1,$2) r', [target.p, evidence === null ? null : JSON.stringify(evidence)]);
    const state = target => one(`select status,detail,failures,active_mission_id,progress_signature,progress_since,
      (select decision_needed from project_organization_nodes where id=$2) decision_needed,
      (select count(*)::int from project_events where project_id=$1 and event like 'standing_%') rounds from work_projects where id=$1`, [target.p, target.node]);
    const mission = missionId => one('select status,detail,deadline,actual_tokens,reserved_tokens from agent_missions where id=$1', [missionId]);
    const events = (target, event) => client.query('select data from project_events where project_id=$1 and event=$2 order by created_at', [target.p, event]).then(r => r.rows.map(row => row.data));

    // ---- 1. the evidence stop -------------------------------------------------------------------------------
    const evidence = await project(); await cover(evidence);
    const failed = await session(evidence, 'blocked', 'evidence exceeds bounded context');
    await stop(evidence, EVIDENCE, 2, {active: failed.m});
    assert.deepEqual(await resume(evidence, {assignmentId: failed.job, chars: 10, inputLimit: 20}).then(r => [r.waiting, r.kind, r.round]), [true, 'management_evidence', 1], 'the first round waits five minutes, measured or not');
    await client.query("update project_events set created_at=created_at-interval '10 minutes' where project_id=$1 and event='block'", [evidence.p]);
    const asked = await resume(evidence);
    assert.deepEqual(asked, {attest: true, kind: 'management_evidence', projectId: evidence.p, managerId: evidence.node, missionId: failed.m, assignmentId: failed.job, round: 1},
      'when due, the database asks for the measurement of that one assignment');
    assert.equal((await state(evidence)).status, 'blocked');
    for (const refused of [{assignmentId: id(), chars: 10, inputLimit: 20}, {assignmentId: failed.job, chars: 21, inputLimit: 20}, {assignmentId: failed.job, chars: 0, inputLimit: 20},
      {assignmentId: failed.job, chars: '10 ', inputLimit: 20}, {assignmentId: failed.job, chars: 10}, {assignmentId: failed.job, chars: -1, inputLimit: 20}, [failed.job, 10, 20]]) {
      const answer = await resume(evidence, refused);
      assert.deepEqual([answer.held, answer.kind], [true, 'management_evidence'], JSON.stringify(refused));
      assert.deepEqual(await state(evidence).then(s => [s.status, s.rounds, s.decision_needed]), ['blocked', 0, false], 'an unmeasured or oversized context changes nothing');
    }
    const due = await value('select public.project_standing_resume_due() r');
    assert.deepEqual(due.resumed, []); assert.deepEqual(due.attest, [asked], 'the pass reports the measurement it needs and starts nothing by itself');
    const lifted = await resume(evidence, {assignmentId: failed.job, chars: 71283, inputLimit: 96000});
    assert.deepEqual([lifted.resumed, lifted.kind, lifted.managerId, lifted.round], [true, 'management_evidence', evidence.node, 1]);
    const after = await state(evidence);
    assert.deepEqual([after.status, after.failures, after.active_mission_id, after.decision_needed, after.progress_signature, after.progress_since],
      ['running', 0, evidence.lifecycle, true, null, null], 'the same manager decides again about the mission the failed session was for; the watchdog starts again');
    const [recorded] = await events(evidence, 'standing_management_retry');
    assert.deepEqual([recorded.kind, recorded.blockedDetail, recorded.evidence, recorded.missionId], ['management_evidence', EVIDENCE, {assignmentId: failed.job, chars: 71283, inputLimit: 96000}, failed.m]);
    assert.equal(await value('select count(*)::int from published where project_id=$1', [evidence.p]), 1);
    assert.equal((await mission(failed.m)).status, 'blocked', 'the failed session itself is history and is not rewritten');
    assert.equal(await resume(evidence), null, 'a running project is left alone');

    // ---- 2. the window of the waiting mission ---------------------------------------------------------------
    // The mission had 30 minutes left when the project stopped 100 minutes ago, and expired during the stop.
    const waiting = await project({lifecycleMinutes: -70, lifecycleStatus: 'blocked', lifecycleDetail: EXPIRED}); await cover(waiting);
    const waitingFailure = await session(waiting, 'blocked', 'evidence exceeds bounded context', 110);
    await stop(waiting, EVIDENCE, 100, {active: waitingFailure.m});
    const before = await mission(waiting.lifecycle);
    assert.equal((await resume(waiting, {assignmentId: waitingFailure.job, chars: 5, inputLimit: 9})).resumed, true);
    const restored = await mission(waiting.lifecycle);
    assert.equal(restored.status, 'running');
    assert.equal(restored.detail, 'Mission window restored after a project stop. Saved work is unchanged.');
    const left = (restored.deadline - Date.now()) / 60000;
    assert.ok(left > 28 && left < 32, 'the mission has again the time it had when the project stopped: ' + left.toFixed(1) + ' minutes');
    const [windowEvent] = await events(waiting, 'mission_window_restored');
    assert.deepEqual([windowEvent.missionId, windowEvent.kind, windowEvent.previousStatus, Date.parse(windowEvent.previousDeadline)], [waiting.lifecycle, 'assessment', 'blocked', before.deadline.getTime()]);
    assert.equal((await events(waiting, 'standing_management_retry'))[0].missionWindow.missionId, waiting.lifecycle);

    // Still running, 20 minutes left at the stop 30 minutes ago: it gets those 30 minutes back.
    const running = await project({lifecycleMinutes: -10}); await cover(running);
    const runningFailure = await session(running, 'blocked', null, 40);
    await stop(running, BOUND, 30, {active: runningFailure.m});
    assert.deepEqual(await resume(running).then(r => [r.resumed, r.kind]), [true, 'management_retry_bound']);
    const extended = (await mission(running.lifecycle)).deadline;
    assert.ok(Math.abs((extended - Date.now()) / 60000 - 20) < 2, 'twenty minutes left again');
    assert.equal((await state(running)).active_mission_id, runningFailure.m, 'for this stop the scheduler makes the transition, as before');

    // Never past the project deadline; not when it had already expired before the stop; not when work in it failed;
    // not when it was blocked for another reason.
    const capped = await project({lifecycleMinutes: -10, deadlineHours: 0.25}); await cover(capped);
    const cappedFailure = await session(capped, 'blocked', null, 40);
    await stop(capped, BOUND, 30, {active: cappedFailure.m});
    await resume(capped);
    assert.equal((await mission(capped.lifecycle)).deadline.getTime(), (await value('select deadline from work_projects where id=$1', [capped.p])).getTime(), 'bounded by the project deadline');
    for (const variant of ['expired-before-stop', 'failed-work', 'other-block']) {
      const target = await project({lifecycleMinutes: variant === 'expired-before-stop' ? -60 : -10,
        lifecycleStatus: 'blocked', lifecycleDetail: variant === 'other-block' ? 'An assignment exhausted recovery attempts.' : EXPIRED});
      await cover(target);
      if (variant === 'failed-work') await client.query("insert into mission_assignments(id,mission_id,role,status) values($1,$2,'compose','failed')", [id(), target.lifecycle]);
      const failure = await session(target, 'blocked', null, 40);
      await stop(target, BOUND, 30, {active: failure.m});
      const saved = await mission(target.lifecycle);
      assert.equal((await resume(target)).resumed, true, 'the project itself is still resumed: ' + variant);
      assert.deepEqual(await mission(target.lifecycle), saved, 'this mission is not restored: ' + variant);
      assert.deepEqual(await events(target, 'mission_window_restored'), []);
    }

    // ---- 3. precision: the stop is named by what stopped the project ------------------------------------------
    const unknown = await project(); await cover(unknown);
    const unknownFailure = await session(unknown, 'blocked', null);
    for (const detail of ['A project milestone is blocked: review asked for changes', 'Project coding-cycle allowance exhausted.', 'Approved project mission limit reached', null]) {
      await stop(unknown, detail, 600, {active: unknownFailure.m});
      assert.equal(await resume(unknown), null, 'a stop that is not named stays for a person: ' + detail);
    }
    await stop(unknown, EVIDENCE, 600, {active: unknownFailure.m});
    assert.equal(await resume(unknown, {assignmentId: unknownFailure.job, chars: 1, inputLimit: 2}), null, 'the evidence stop needs a session that failed before any call');
    const mismatch = await project(); await cover(mismatch);
    const prepared = await session(mismatch, 'blocked', 'evidence exceeds bounded context');
    await stop(mismatch, BOUND, 600, {active: prepared.m});
    assert.equal(await resume(mismatch), null, 'and the retry bound needs a session that did not fail that way');
    const noManager = await project(); await cover(noManager);
    await stop(noManager, BOUND, 600, {active: noManager.lifecycle});
    assert.equal(await resume(noManager), null, 'a management stop needs a failed management session as the active mission');

    const uncovered = await project();
    const uncoveredFailure = await session(uncovered, 'blocked', null);
    await stop(uncovered, BOUND, 600, {active: uncoveredFailure.m});
    assert.equal(await resume(uncovered), null, 'without a standing authorization nothing is resumed');
    await cover(uncovered, id());
    assert.equal(await resume(uncovered), null, 'an authorization of someone who does not own the project does not cover it');
    const legacy = await project({organizationVersion: 0}); await cover(legacy);
    await stop(legacy, COORDINATION, 600);
    assert.equal(await resume(legacy), null);
    const expired = await project({deadlineHours: -1}); await cover(expired);
    await stop(expired, COORDINATION, 600);
    assert.equal(await resume(expired), null, 'the project deadline is never moved or ignored');

    // ---- 4. the same coordination error twice ----------------------------------------------------------------
    const fail = async target => {
      const lease = await value("update work_projects set status='running',lease=gen_random_uuid(),lease_until=now()+interval '2 minutes' where id=$1 returning lease", [target.p]);
      await client.query('select public.finish_work_project($1,$2,$3,$4)', [target.p, lease, 'error', JSON.stringify({detail: COORDINATION})]);
      return value('select status from work_projects where id=$1', [target.p]);
    };
    const plain = await project({actor: id()});
    assert.equal(await fail(plain), 'running'); assert.equal(await fail(plain), 'failed', 'without a standing authorization the rule is unchanged');
    const repeated = await project(); await cover(repeated);
    await client.query('update work_projects set active_mission_id=$2 where id=$1', [repeated.p, repeated.lifecycle]);
    assert.equal(await fail(repeated), 'running');
    assert.equal(await fail(repeated), 'blocked', 'a covered project is stopped, not ended');
    assert.equal(await value('select detail from work_projects where id=$1', [repeated.p]), COORDINATION, 'with the full text of the error');
    assert.deepEqual(await resume(repeated).then(r => [r.waiting, r.kind, r.round]), [true, 'coordination_error', 1]);
    await client.query("update project_events set created_at=created_at-interval '6 minutes' where project_id=$1", [repeated.p]);
    const again = await resume(repeated);
    assert.deepEqual([again.resumed, again.kind, again.managerId ?? null, again.round], [true, 'coordination_error', null, 1]);
    assert.deepEqual(await state(repeated).then(s => [s.status, s.failures, s.active_mission_id, s.progress_since]), ['running', 0, repeated.lifecycle, null]);
    assert.deepEqual(await events(repeated, 'standing_project_retry').then(rows => rows.map(row => [row.kind, row.round, row.blockedDetail])), [['coordination_error', 1, COORDINATION]]);
    assert.deepEqual(await events(repeated, 'standing_management_retry'), [], 'a retry that is not a management retry does not restart a manager\'s failure count');
    // The error is still there: one more attempt, stopped again, and the next round waits twice as long.
    assert.equal(await fail(repeated), 'running'); assert.equal(await fail(repeated), 'blocked');
    await client.query("update project_events set created_at=created_at-interval '6 minutes' where project_id=$1 and event in ('block','error')", [repeated.p]);
    assert.deepEqual(await resume(repeated).then(r => [r.waiting, r.round]), [true, 2], 'round two waits ten minutes');
    await client.query("update project_events set created_at=created_at-interval '5 minutes' where project_id=$1 and event in ('block','error')", [repeated.p]);
    assert.equal((await resume(repeated)).resumed, true);
    // Progress restarts the count of rounds.
    assert.equal(await fail(repeated), 'running'); assert.equal(await fail(repeated), 'blocked');
    await client.query("update project_events set created_at=clock_timestamp()-interval '30 minutes' where project_id=$1 and event='standing_project_retry'", [repeated.p]);
    await client.query("insert into project_events(project_id,event,created_at) values($1,'advance',clock_timestamp()-interval '10 minutes')", [repeated.p]);
    await client.query("update project_events set created_at=clock_timestamp()-interval '6 minutes' where project_id=$1 and event in ('block','error')", [repeated.p]);
    assert.deepEqual(await resume(repeated).then(r => [r.resumed, r.round]), [true, 1]);

    // ---- 5. the progress watchdog and the settlement stop ----------------------------------------------------
    const stalled = await project(); await cover(stalled);
    await stop(stalled, WATCHDOG, 6);
    assert.deepEqual(await resume(stalled).then(r => [r.resumed, r.kind]), [true, 'no_progress']);
    // Every stop suspends the window of the mission that waits: the active lifecycle mission itself, or the one an
    // active management session is deciding about. Each had 20 minutes left when the project stopped 30 minutes ago.
    const direct = await project({lifecycleMinutes: -10}); await cover(direct);
    await stop(direct, WATCHDOG, 30, {active: direct.lifecycle});
    assert.deepEqual(await resume(direct).then(r => [r.resumed, r.kind]), [true, 'no_progress']);
    assert.ok(Math.abs(((await mission(direct.lifecycle)).deadline - Date.now()) / 60000 - 20) < 2, 'the active lifecycle mission has its twenty minutes again');
    const deciding = await project({lifecycleMinutes: -10}); await cover(deciding);
    const decision = await session(deciding, 'running', null, 40);
    await stop(deciding, WATCHDOG, 30, {active: decision.m});
    assert.deepEqual(await resume(deciding).then(r => [r.resumed, r.kind]), [true, 'no_progress']);
    assert.ok(Math.abs(((await mission(deciding.lifecycle)).deadline - Date.now()) / 60000 - 20) < 2, 'so has the mission a management session is deciding about');
    assert.equal((await events(deciding, 'standing_project_retry'))[0].missionWindow.missionId, deciding.lifecycle);
    assert.deepEqual(await state(deciding).then(s => [s.status, s.active_mission_id]), ['running', decision.m], 'the session that was deciding stays the active mission');
    // A usage stop is set by the settlement of a call, whatever the project was doing. It records what it replaced
    // and is resumed only when that was a running project, counted from the moment the stop was set.
    const settleOver = async (target, {reserved = 10, actual = 12, exposure = 900} = {}) => {
      const job = id(), call = id();
      await client.query("insert into mission_assignments(id,mission_id,role,status) values($1,$2,'compose','completed')", [job, target.lifecycle]);
      await client.query("insert into mission_calls(id,job_id,status,reserved_tokens,organization_exposure_microusd,created_at) values($1,$2,'reserved',$3,$4,clock_timestamp()-interval '40 minutes')", [call, job, reserved, exposure]);
      await client.query("update mission_calls set status='completed',actual_tokens=$2 where id=$1", [call, actual]);
      return call;
    };
    const age = (target, event, minutes) => client.query('update project_events set created_at=clock_timestamp()-make_interval(mins=>$3) where project_id=$1 and event=$2', [target.p, event, minutes]);
    const usage = await project({ceiling: 1000, lifecycleMinutes: 20}); await cover(usage);
    await client.query("update work_projects set status='running',detail='Working',active_mission_id=$2 where id=$1", [usage.p, usage.lifecycle]);
    const overCall = await settleOver(usage);
    assert.deepEqual(await state(usage).then(s => [s.status, s.detail]), ['blocked', USAGE], 'the settlement stops the project exactly as before');
    assert.deepEqual(await events(usage, 'usage_stop'), [{callId: overCall, previousStatus: 'running', previousDetail: 'Working', reservedTokens: 10, actualTokens: 12}], 'and records what it replaced');
    assert.deepEqual(await resume(usage).then(r => [r.waiting, r.kind, r.round]), [true, 'usage_over_reservation', 1], 'the delay counts from the stop, not from the call that was made forty minutes earlier');
    await age(usage, 'usage_stop', 6);
    await settleOver(usage, {exposure: 50});
    assert.equal((await events(usage, 'usage_stop')).length, 1, 'a second call over its reservation during the same stop adds no second record');
    const usageWindow = (await mission(usage.lifecycle)).deadline;
    assert.deepEqual(await resume(usage).then(r => [r.resumed, r.kind]), [true, 'usage_over_reservation'], 'one call over its reservation, inside the recorded ceiling');
    assert.ok(Math.abs(((await mission(usage.lifecycle)).deadline - usageWindow) / 60000 - 6) < 1, 'the waiting mission gets back the six minutes the stop took, not the forty since the call');
    assert.ok(Math.abs((Date.now() - Date.parse((await events(usage, 'standing_project_retry')).at(-1).blockedAt)) / 60000 - 6) < 1, 'and the round records when the stop was set');
    await settleOver(usage, {exposure: 200});
    await age(usage, 'usage_stop', 12);
    assert.deepEqual(await resume(usage).then(r => [r.held, r.kind]), [true, 'usage_over_reservation'], 'above the recorded ceiling the stop stays');
    assert.equal((await state(usage)).status, 'blocked');
    assert.equal(await value('select ceiling_microusd::int from project_organization_authority where project_id=$1', [usage.p]), 1000, 'the ceiling is never changed here');
    for (const [status, detail] of [['paused', 'Paused by the owner'], ['stopped', 'Stopped by the owner'], ['failed', 'Project coordination failed']]) {
      const other = await project(); await cover(other);
      await client.query('update work_projects set status=$2,detail=$3 where id=$1', [other.p, status, detail]);
      await settleOver(other); await age(other, 'usage_stop', 180);
      assert.deepEqual(await state(other).then(s => [s.status, s.detail]), ['blocked', USAGE], 'the settlement stops a ' + status + ' project too, as before');
      assert.equal((await events(other, 'usage_stop'))[0].previousStatus, status);
      assert.equal(await resume(other), null, 'a usage stop that replaced a ' + status + ' project is not resumed');
      assert.deepEqual(await state(other).then(s => [s.status, s.detail, s.rounds]), ['blocked', USAGE, 0]);
    }
    // A usage stop that replaced an earlier stop puts that stop back; the earlier stop is decided by its own rule.
    const over = await project({ceiling: 1000}); await cover(over);
    await stop(over, 'Project coordination error: Error; over', 30);
    await settleOver(over);
    assert.deepEqual(await state(over).then(s => [s.status, s.detail]), ['blocked', USAGE]);
    assert.deepEqual(await resume(over).then(r => [r.waiting, r.kind]), [true, 'usage_over_reservation'], 'after its own delay');
    await age(over, 'usage_stop', 6);
    assert.deepEqual(await resume(over).then(r => [r.restored, r.kind]), [true, 'usage_over_reservation']);
    assert.deepEqual(await state(over).then(s => [s.status, s.detail, s.rounds]), ['blocked', 'Project coordination error: Error; over', 0], 'the earlier stop is back and nothing was started');
    assert.deepEqual(await events(over, 'usage_stop_lifted').then(rows => rows.map(row => row.restoredDetail)), ['Project coordination error: Error; over']);
    assert.deepEqual(await resume(over).then(r => [r.resumed, r.kind]), [true, 'coordination_error'], 'and is resumed by its own rule');
    const overUnknown = await project({ceiling: 1000}); await cover(overUnknown);
    await stop(overUnknown, 'Verification is required before continuation', 30);
    await settleOver(overUnknown); await age(overUnknown, 'usage_stop', 6);
    assert.equal((await resume(overUnknown)).restored, true);
    assert.equal(await resume(overUnknown), null, 'an earlier stop that is not named stays, with its own text');
    assert.deepEqual(await state(overUnknown).then(s => [s.status, s.detail, s.rounds]), ['blocked', 'Verification is required before continuation', 0]);
    const overHeld = await project({ceiling: 1000}); await cover(overHeld);
    await stop(overHeld, 'Project coordination error: Error; held', 30);
    await settleOver(overHeld, {exposure: 1200}); await age(overHeld, 'usage_stop', 6);
    assert.deepEqual(await resume(overHeld).then(r => [r.held, r.kind]), [true, 'usage_over_reservation'], 'above the recorded ceiling the usage stop stays over the earlier one');
    assert.deepEqual(await state(overHeld).then(s => [s.status, s.detail]), ['blocked', USAGE]);
    const unrecorded = await project(); await cover(unrecorded);
    await stop(unrecorded, USAGE, 180, {event: null});
    assert.equal(await resume(unrecorded), null, 'a usage stop without a record of what it replaced is left alone');

    // ---- 6. a call whose outcome stayed unknown ----------------------------------------------------------------
    const call = async (target, options = {}) => {
      const job = id(), c = id();
      await client.query("insert into mission_assignments(id,mission_id,role,status) values($1,$2,'work','failed')", [job, options.mission ?? target.lifecycle]);
      await client.query(`insert into mission_calls(id,job_id,status,reserved_tokens,actual_tokens,provider_receipt,organization_exposure_microusd,created_at)
        values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-make_interval(mins=>$8))`,
        [c, job, options.status ?? 'uncertain', 46439, options.actual ?? null, options.receipt ?? null, 650146, options.minutesAgo ?? 180]);
      return c;
    };
    const callRow = c => one('select status,actual_tokens,reserved_tokens,provider_receipt,organization_exposure_microusd::int exposure from mission_calls where id=$1', [c]);
    const settled = await project(); await cover(settled);
    await client.query('update agent_missions set actual_tokens=7316,reserved_tokens=53755 where id=$1', [settled.lifecycle]);
    const unknownCall = await call(settled), recent = await call(settled, {minutesAgo: 30}), receipted = await call(settled, {receipt: JSON.stringify({version: 1})});
    const projected = await call(settled), completed = await call(settled, {status: 'completed', actual: 5});
    await client.query('insert into benchmark_budget_calls(request_key) values($1)', [projected]);
    const strangerProject = await project({actor: id()}), strangersCall = await call(strangerProject);
    const untouched = [await callRow(recent), await callRow(receipted), await callRow(projected), await callRow(completed), await callRow(strangersCall)];
    const pass = await value('select public.project_standing_resume_due() r');
    assert.deepEqual(pass.settled, [unknownCall], 'only a call of a covered project, unknown for an hour, without receipt or ledger projection');
    const done = await callRow(unknownCall);
    assert.deepEqual([done.status, done.actual_tokens, done.reserved_tokens, done.exposure], ['completed', 46439, 46439, 650146], 'settled at the reservation it already held; its exposure is unchanged');
    assert.equal(done.provider_receipt, null, 'the receipt stays empty: there is no provider response to prove');
    assert.deepEqual(await mission(settled.lifecycle).then(m => [m.actual_tokens, m.reserved_tokens]), [7316 + 46439, 53755], 'the mission records it as used; nothing is released');
    assert.deepEqual(await events(settled, 'unknown_call_settled').then(rows => rows.map(row => [row.callId, row.reservedTokens, row.settlement, /no provider receipt exists/.test(row.basis)])),
      [[unknownCall, 46439, 'reservation_retained', true]], 'the settlement and its basis are a project event');
    assert.deepEqual([await callRow(recent), await callRow(receipted), await callRow(projected), await callRow(completed), await callRow(strangersCall)], untouched);
    assert.deepEqual((await value('select public.project_standing_resume_due() r')).settled, [], 'settling is done once');
    assert.deepEqual(await value('select public.project_settle_unknown_calls($1) r', [strangerProject.p]), {settled: []}, 'a project without a standing authorization is not settled');

    // ---- 7. only the server may call any of it ------------------------------------------------------------------
    for (const role of ['anon', 'authenticated']) for (const name of ['project_standing_resume(uuid,jsonb)', 'project_standing_resume_due()', 'project_settle_unknown_calls(uuid)', 'project_restore_mission_window(uuid,uuid,timestamptz)'])
      assert.equal(await value('select has_function_privilege($1,$2,$3) r', [role, 'public.' + name, 'execute']), false, role + ' cannot execute ' + name);
    for (const name of ['project_standing_resume(uuid,jsonb)', 'project_standing_resume_due()', 'project_settle_unknown_calls(uuid)', 'project_restore_mission_window(uuid,uuid,timestamptz)'])
      assert.equal(await value('select has_function_privilege($1,$2,$3) r', ['service_role', 'public.' + name, 'execute']), true);
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, {recursive: true, force: true});
  }
});
