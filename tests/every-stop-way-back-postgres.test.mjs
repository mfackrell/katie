import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startRelease, seed, tick, decide, resume, project, pkg, events, one, scalar, acceptOrganization} from './helpers/negative-outcomes-lifecycle.mjs';
import {definition, files, source} from './helpers/migration-source.mjs';

// Every stop of a covered project has a recorded way back. This suite runs both migrations exactly as written over the
// release's own definitions, through the calls of the service, on a covered project in every phase and on ones that are
// not covered. Synthetic projects only; no real identifiers.
const file = suffix => source(files.find(name => name.endsWith(suffix)));
const fixture = name => readFileSync(new URL('./fixtures/' + name + '.sql', import.meta.url), 'utf8');
const between = (text, from, to) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return text.slice(start, end + to.length);
};
const sql = file('_every_stop_way_back.sql'), releases = file('_release_way_back.sql');
// What they stand on, in the order of its migrations. Two of those need more of the service than the captured release
// holds; of them the parts that are read here.
const step = file('_delivery_next_step.sql'), record = file('_run_without_record.sql');
const replacing = (text, helper, name) => between(text, `create or replace function pg_temp.${helper}`, '$replace$;') + between(text, `do $patch$\ndeclare body text:=pg_get_functiondef('public.${name}(`, 'end $patch$;');
const EARLIER = ['set check_function_bodies=off', fixture('usage-never-stops-release'), ...['_project_release_phase.sql', '_release_requests_production_build.sql',
  '_project_research_review_recovery.sql', '_director_opening_decision.sql', '_usage_never_stops_covered_projects.sql', '_manager_pause_corrections.sql'].map(file),
definition(step, 'project_delivery_step_owed'), replacing(step, 'delivery_step_replace', 'project_waiting_on_owner'),
...['_ordered_work_material.sql', '_ordered_work_corrections.sql', '_orders_follow_the_lead.sql', '_refused_plan_revised.sql', '_failures_and_owner_words_first.sql',
  '_specification_reads_repository.sql', '_replaced_plans_are_over.sql'].map(file), fixture('start-capacity-schema'),
...['_start_capacity.sql', '_direct_package_staff.sql', '_package_pair_assesses.sql'].map(file),
between(record, 'create table if not exists public.developer_granted_runs(', 'for each statement execute function public.developer_granted_runs_immutable();'),
definition(record, 'developer_run_without_record'), definition(record, 'developer_task_without_record'), replacing(record, 'run_record_replace', 'project_delivery_step_owed'),
...['_worker_serves_every_project.sql', '_plan_pause_counts_repetitions.sql', '_covered_projects_open_themselves.sql', '_a_step_has_time_to_think.sql'].map(file),
// An uncovered resume looks for work of earlier recoveries first, and there is none here. The account of the benchmark here is a developer's.
...[['_retained_package_transport_retry.sql', 'project_org_retained_transport_failure'], ['_retained_transport_watchdog.sql', 'project_org_retained_transport_watchdog_receipt']].map(([from, name]) => between(file(from), `CREATE FUNCTION public.${name}(`, '$function$;')),
...['project_org_management_archive_retry', 'project_org_native_dispatch_wait', 'project_org_approved_management_retry'].map(name => `create or replace function public.${name}(uuid,uuid) returns jsonb language sql as 'select null::jsonb'`),
"create function benchmark_effective_account_cap_benchmark(uuid) returns bigint language sql as 'select null::bigint'",
between(file('_ordinary_developer_authority.sql'), 'create function benchmark_effective_account_cap(', '$$;').replace('create', 'create or replace')];
const CREATED = {project_coding_plan_ended: 'uuid', project_coding_run_at_work: 'uuid', project_held: 'uuid', project_org_return_plan: 'uuid,text,jsonb', project_standing_prepare: 'uuid,text,integer'};
const PATCHED = ['claim_work_project', 'control_work_project', 'developer_current_mission_authority', 'finish_work_project', 'project_org_decide_before_director_recovery', 'project_org_decide_hierarchy',
  'project_org_direct_package_evidence', 'project_org_independent_failure', 'project_org_management_resting', 'project_org_retained_native_build_wait', 'project_org_schedule_before_director_recovery',
  'project_standing_resume', 'project_standing_resume_due'];
const OF_RELEASES = {created: {project_release_way_back: 'integer,integer', project_release_word: 'uuid,uuid,uuid,text'}, patched: ['project_release_close_failed', 'project_release_project', 'project_release_retry']};
const CONTINUES = 'The work on this project continues. Everything that is finished is kept.';
const REVISED = 'Building and checking the product has shown points that the plan does not settle yet. The plan is revised with them, and then the work goes on. Everything that is finished is kept.';
const PREVIEW = 'No usable Preview of the finished version came. Only a changed version gets a new one, and its production build has to pass.';
const UNNAMED = 'Something that nobody has named.';
const STANDSTILL = 'No new completed artifact or external execution transition for 00:45:00 in delivery. Work is blocked; saved results and charges are retained.';
const BOUND = 'Project management cannot achieve its objective within bounded retry authority';

let release, was, now_, copies = 0;
// A copy of a prepared database. Its own name makes it the template of further copies.
const copy = async (template = now_) => { const db = await release.fresh(template); return {db, name: 'scenario_' + ++copies}; };
before(async () => {
  release = await startRelease();
  const first = await copy('patched');
  for (const part of EARLIER) await first.db.query(part);
  was = first.name;
  const second = await copy(was);
  await second.db.query(sql); await second.db.query(releases);
  now_ = second.name;
}, {timeout: 600000});
after(async () => { await release?.stop(); });

// Rows are written as stored records, without the guards that admit them live.
const put = async (db, statement, args = []) => {
  await db.query('set session_replication_role=replica');
  try { return await db.query(statement, args); } finally { await db.query('set session_replication_role=origin').catch(() => {}); }
};
// Every case of a table starts from the same rows.
const apart = async (db, work) => { await db.query('begin'); try { return await work(); } finally { await db.query('rollback'); } };
const uuid = db => scalar(db, 'select gen_random_uuid() id');

// A project whose plan of one milestone was written, reviewed and approved ten days ago. In development its first coding
// run went to GitHub; in a later phase its code is verified and its package accepted.
async function planned({covered = true, shape = 'direct', phase = 'development', template = now_, run = {}, inside = null} = {}) {
  const {db, name} = inside ? {db: inside} : await copy(template), ids = await seed(db, {shape, covered, state: null});
  ids.plan = await uuid(db); ids.account = await uuid(db);
  await put(db, `insert into public.agent_missions(id,objective,team,status,result,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
    select $2,'Write the plan.',jsonb_agg(to_jsonb(a)),'completed','Reviewed.',120000,now()-interval '9 days',$1,'specification','{}',now()-interval '10 days' from public.managed_agents a where a.id=any($3::uuid[])`,
  [ids.project, ids.plan, [ids.agents.developer, ids.agents.reviewer]]);
  await put(db, `insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome,created_at)
    values($1,$2,'specification',0,0,'{}','{"specification_reviewed":true}',now()-interval '10 days')`, [ids.project, ids.plan]);
  await put(db, `insert into public.project_events(project_id,event,data,created_at) select $1,e.name,case e.name when 'approve' then jsonb_build_object('approval_hash',$2::text,'previous_status','awaiting_approval') else '{}' end,
    now()-interval '10 days'+e.n*interval '1 minute' from (values('spec',1),('approve',2),('child',3)) e(name,n)`, [ids.project, ids.scope]);
  await put(db, `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_project_id,developer_task_id) values($1,'developer',$2,1000000,$3,$4)`,
    [ids.account, ids.actor, ids.project, ids.developmentJob]);
  await put(db, `update public.work_projects set phase=$2,spec=spec||'{"allowedPaths":["app/demo/"]}' where id=$1`, [ids.project, phase]);
  if (phase === 'development') {
    for (const [statement, id] of [
      ["update public.work_projects set milestone_index=0,verified_sha=null,preview=null,active_mission_id=(select mission_id from public.project_runs where project_id=$1 and kind='development') where id=$1", ids.project],
      ["update public.agent_missions set status='running',deadline=now()+interval '2 days' where id=$1", ids.developmentMission],
      ["update public.mission_assignments set status='waiting_external',result=null where id=$1", ids.developmentJob],
      ["update public.agent_tasks set status='submitted',external='{\"attempted\":true}' where id=$1", ids.developmentJob],
      ["update public.project_work_packages set status='running',evidence=null where id=$1", ids.package],
      ["update public.project_runs set outcome=null where project_id=$1 and kind='development'", ids.project],
      ['delete from public.project_organization_decisions where project_id=$1', ids.project],
    ]) await put(db, statement, [id]);
    ids.approval = await approval(db, ids, run);
  }
  return {db, ids, name};
}
// An approval of the coding task as the service saves it: with the time its run may take, in hours, and the state it starts from.
async function approval(db, ids, {ago = 1, takes = 4, ends = 48, start = null, run = null, task = ids.developmentJob} = {}) {
  const id = await uuid(db);
  await put(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,created_at)
    select $1,$2,$3,$4,$5,'example/demo-game','fixture-model',repeat('a',64),1000,now()+$6*interval '1 hour',$7,$8,$8,$9,(select a.id from public.benchmark_native_spending_approvals a where a.task_id=$8 order by a.created_at desc limit 1),now()-$10*interval '1 hour'`,
  [id, ids.owner, ids.actor, ids.chat, ids.account, ends, ids.project, task, JSON.stringify({version: 'ordinary-developer-v1', scopeHash: ids.scope,
    delivery: {native: {run: {timeoutSeconds: takes * 3600}}, basis: {checkpoint: start}}}), ago]);
  if (run) await put(db, 'insert into public.developer_granted_runs(approval_id,grant_id,task_id,run_id,run_attempt) values($1,gen_random_uuid(),$2,$3,1)', [id, task, run]);
  return id;
}
const OVER = {ago: 10};
const happened = (db, ids, event, data = {}, minutes = 0) => put(db, "insert into public.project_events(project_id,event,data,created_at) values($1,$2,$3,now()-$4*interval '1 minute')", [ids.project, event, JSON.stringify(data), minutes]);
// The project stopped so many minutes ago with this text, after so many rounds without a step forward, one an hour.
async function stopped(db, ids, detail = UNNAMED, {minutes = 180, rounds = 0, recorded = true, data = {}} = {}) {
  await put(db, "update public.work_projects set status='blocked',detail=$2,updated_at=now()-$3*interval '1 minute' where id=$1", [ids.project, detail, minutes]);
  for (let i = 1; i <= rounds; i++) await happened(db, ids, 'standing_project_retry', {kind: i % 2 ? 'stopped' : 'lifecycle_job_failed', round: i}, minutes + 10 + 60 * (rounds - i));
  if (recorded) await happened(db, ids, 'block', {detail, ...data}, minutes);
}
// A newer version of the product, made from the project that it names.
const newer = async (db, ids, {status = 'completed', paths = ['docs/other.md'], from = null, merged = false, minutes = -1, repository = null} = {}) => {
  const id = await uuid(db);
  await put(db, `insert into public.work_projects select (jsonb_populate_record(p,jsonb_build_object('id',$2::uuid,'request_id',$2::text,'chat_id',$2::uuid,'status',$3::text,'created_at',p.created_at-$4*interval '1 minute','repository_id',coalesce($5::uuid,p.repository_id),
    'spec',p.spec||jsonb_build_object('allowedPaths',$6::jsonb)))).* from public.work_projects p where p.id=$1`, [ids.project, id, status, minutes, repository, JSON.stringify(paths)]);
  if (from) await put(db, "insert into public.project_events(project_id,event,data) values($1,'project_change_requested',jsonb_build_object('sourceProjectId',$2::uuid))", [id, from]);
  if (merged) await put(db, `insert into public.project_releases(project_id,verified_sha,task_id,issue_number,repository,development_run_id,scope_prefixes,scope_hash,contract_hash,authorization_id,state,merge_sha) values($1,repeat('ab',20),$2,7,'example/demo-game',4242,'["app/demo/"]',$3,repeat('c',64),gen_random_uuid(),'merged',$4)`,
    [id, ids.developmentJob, ids.scope, merged === true ? 'c'.repeat(40) : null]);
  return id;
};
const set = (db, ids, columns) => put(db, `update public.work_projects set ${columns} where id=$1`, [ids.project]);
const texts = async (db, ids) => (await db.query('select text from public.fixture_published where project_id=$1 order by at', [ids.project])).rows.map(r => r.text);
const mission = (db, id) => one(db, 'select * from public.agent_missions where id=$1', [id]);
// What became of the jobs, by name, and which of them nobody holds.
const jobStates = async (db, jobs) => (await db.query("select job_key||' '||status||case when lease is null then ' free' else '' end state from public.mission_assignments where id=any($1::uuid[]) order by array_position($1::uuid[],id)", [Object.values(jobs)])).rows.map(r => r.state);
const task = (db, id) => one(db, 'select * from public.agent_tasks where id=$1', [id]);
const runOf = (db, id) => one(db, 'select * from public.project_runs where mission_id=$1', [id]);
const atWork = (db, ids) => scalar(db, 'select public.project_coding_run_at_work($1)', [ids.project]);
const held = (db, id) => scalar(db, 'select public.project_held($1)', [id]);
const returned = async (db, ids) => { const p = await project(db, ids.project); return p.phase === 'specification' && p.approved_hash === null && (await runOf(db, ids.plan)).outcome.findings; };

// Everything of the schema that a migration can change, and every stored row.
const functions = db => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
const rules = db => scalar(db, `select jsonb_object_agg(conrelid::regclass||' '||conname,pg_get_constraintdef(oid)) from pg_constraint where connamespace='public'::regnamespace`);
async function records(db) {
  const names = (await db.query("select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1")).rows.map(r => r.relname);
  const {rows} = await db.query(names.map(name => `select '${name}' name,coalesce(jsonb_agg(to_jsonb(x)),'[]') records from public."${name}" x`).join(' union all '));
  return Object.fromEntries(rows.map(r => [r.name, r.records]));
}

test('the migrations add seven functions, change sixteen and three rules, touch no record, run twice and leave anything unexpected alone', async () => {
  const {db} = await planned({template: was}), old = {functions: await functions(db), rules: await rules(db), records: await records(db)};
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated');
  const check = async (migration, created, patched, changedRules) => {
    assert.match(migration, /^begin;/); assert.match(migration, /^commit;\s*$/m);
    const before = {functions: await functions(db), rules: await rules(db)};
    await db.query(migration);
    const now = {functions: await functions(db), rules: await rules(db)}, names = keys => keys.map(key => now.functions[key][0]).sort();
    assert.deepEqual(names(Object.keys(now.functions).filter(key => !before.functions[key])), Object.keys(created));
    assert.deepEqual(names(Object.keys(now.functions).filter(key => before.functions[key] && before.functions[key][1] !== now.functions[key][1])), patched);
    for (const key of Object.keys(before.functions)) assert.deepEqual(now.functions[key].slice(2), before.functions[key].slice(2), key + ' keeps its privileges and settings');
    for (const [name, args] of Object.entries(created)) {
      const [, , definer, settings] = now.functions[Object.keys(now.functions).find(key => key.startsWith(name + '('))];
      assert.deepEqual([definer, settings], [true, ['search_path=public, pg_temp']], name);
      for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]])
        assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3) p', [role, `public.${name}(${args})`, 'execute']), allowed, name + ' ' + role);
    }
    const differing = [...new Set([...Object.keys(before.rules), ...Object.keys(now.rules)])].filter(key => before.rules[key] !== now.rules[key]).sort();
    assert.deepEqual(Object.fromEntries(differing.map(key => [key, now.rules[key] ?? null])), changedRules);
    await db.query(migration);
    assert.deepEqual({functions: await functions(db), rules: await rules(db)}, now, 'a second run changes nothing');
  };
  await check(sql, CREATED, PATCHED, {'project_work_packages project_work_packages_plan_milestone_key': 'UNIQUE (project_id, scope_hash, milestone_index)', 'project_work_packages project_work_packages_project_id_milestone_index_key': null});
  await check(releases, OF_RELEASES.created, OF_RELEASES.patched, {'project_releases project_releases_attempt_check': 'CHECK (((attempt >= 1) AND (attempt <= 99)))', 'project_releases project_releases_retries_check': 'CHECK (((retries >= 0) AND (retries <= 99)))'});
  assert.deepEqual(await records(db), old.records);

  // What a migration needs, and a statement that is not there exactly once.
  const other = (await copy(was)).db, all = async () => [await functions(other), await rules(other)], untouched = await all();
  const refused = async (migration, message) => { await assert.rejects(other.query(migration), message); await other.query('rollback'); assert.deepEqual(await all(), untouched); };
  for (const [kind, object] of [['table', 'developer_granted_runs'], ['function', 'project_org_plan_step(uuid,uuid)'], ['function', 'project_org_staff(uuid)'], ['function', 'project_delivery_step_owed(uuid)']]) {
    await other.query(`alter ${kind} public.${object} rename to elsewhere`);
    await assert.rejects(other.query(sql), /The rules for a refused plan, for a run without a record and for the opening of a project are required first/, object);
    await other.query('rollback');
    await other.query(`alter ${kind} public.elsewhere${object.match(/\(.*/)?.[0] ?? ''} rename to ${object.replace(/\(.*/, '')}`);
  }
  await refused(releases, /The way back of every stop is required first/);
  for (const [migration, signature, statement, elsewise, needs = null] of [
    [sql, 'claim_work_project()', "lease_until=now()+interval '2 minutes',updated_at=now() where id=p.id returning * into p;", ["'2 minutes'", "'120 seconds'"]],
    [releases, 'project_release_retry(uuid,text)', ' or r.retries >= 10 or (r.merge_sha is null and r.attempt >= 10) then', ['r.retries >= 10', 'r.retries > 9'], sql]]) {
    if (needs) await other.query(needs);
    const body = await scalar(other, 'select pg_get_functiondef($1::regprocedure) d', ['public.' + signature]);
    assert.equal(body.split(statement).length, 2);
    for (const [times, changed] of [[0, body.replace(statement, () => statement.replace(...elsewise))], [2, body.replace(statement, () => statement + '\n--' + statement)]]) {
      await other.query(changed);
      const found = await all();
      await assert.rejects(other.query(migration), new RegExp(`Unexpected definition of ${signature.replace(/\(.*/, '')}\\(.*\\): the statement to change occurs ${times} times`));
      await other.query('rollback');
      assert.deepEqual(await all(), found);
    }
    await other.query(body);
  }
});

test('a stop without a name goes on after a pause that doubles with every round since the last step forward', async () => {
  const {db, ids} = await planned(), neighbour = {project: await uuid(db)};
  for (const [event, minutes] of [['standing_project_retry', 5], ['advance', 4]]) await happened(db, neighbour, event, {kind: 'stopped'}, minutes); // says nothing about this one
  const round = (minutes, rounds) => apart(db, async () => { await stopped(db, ids, UNNAMED, {minutes, rounds}); return resume(db, ids.project); });
  for (const [rounds, pause] of [5, 10, 20, 40, 60, 60].entries()) {
    const early = await round(pause - 1, rounds), late = await round(pause + 1, rounds);
    assert.deepEqual([early.waiting, early.kind, early.round, late.resumed, late.kind, late.round, late.prepared], [true, 'stopped', rounds + 1, true, 'stopped', rounds + 1, undefined], `${rounds} rounds`);
  }
  // Every round counts, whatever its stop was called, until something came forward. A new start alone is no step forward.
  const after = (event, data) => apart(db, async () => { await stopped(db, ids, UNNAMED, {minutes: 20, rounds: 4}); await happened(db, ids, event, data, 25); return (await resume(db, ids.project)).round; });
  for (const event of ['spec', 'approve', 'advance', 'preview', 'browser', 'retry', 'complete', 'resume']) assert.equal(await after(event), 1, event);
  assert.equal(await after('plan_revision', {reason: 'plan_returned'}), 1);
  for (const [event, data] of [['child'], ['note'], ['plan_revision', {reason: 'plan_refused'}], ['standing_project_hold', {kind: 'stopped'}]]) assert.equal(await after(event, data), 5, event);
  assert.equal(await after('standing_management_retry'), 6);
  // A stop that left no event waits from the last round.
  await apart(db, async () => {
    await stopped(db, ids);
    for (const minutes of [40, 1]) await happened(db, ids, 'standing_project_retry', {kind: 'stopped'}, minutes);
    const waits = await resume(db, ids.project);
    assert.deepEqual([waits.waiting, waits.round, Math.round((Date.parse(waits.until) - Date.now()) / 60000)], [true, 3, 19]);
  });

  // The project runs again, and what it did and why is recorded.
  await stopped(db, ids, UNNAMED, {rounds: 2});
  const authority = await scalar(db, 'select id from public.developer_standing_authorizations where project_id=$1', [ids.project]), blockedAt = (await events(db, ids.project, 'block'))[0].created_at;
  assert.deepEqual(await resume(db, ids.project), {resumed: true, projectId: ids.project, kind: 'stopped', managerId: null, round: 3, standingAuthorizationId: authority});
  const p = await project(db, ids.project), {data} = (await events(db, ids.project, 'standing_project_retry')).at(-1);
  assert.deepEqual([p.status, p.phase, p.detail, p.approved_hash, p.active_mission_id, p.cycles], ['running', 'development', CONTINUES, ids.scope, ids.developmentMission, 1]);
  assert.deepEqual({...data, blockedAt: new Date(data.blockedAt)}, {kind: 'stopped', round: 3, standingAuthorizationId: authority, blockedAt, blockedDetail: UNNAMED, activeMissionId: ids.developmentMission, missionWindow: null});
  assert.deepEqual(await texts(db, ids), [CONTINUES]);
  assert.equal(await resume(db, ids.project), null, 'a running project is left alone');
});

const UNIT = 'The review worker failed before its result could be verified: The provider gave no answer.';
test('a stop with a name goes on after the same pause and never waits for a state that nobody changes', async () => {
  const {db, ids} = await planned({run: OVER});
  for (const [detail, kind] of [[UNIT, 'lifecycle_job_failed'], ['Worker window unavailable within its bounded authority: the reviewer', 'window_unavailable'],
    ['Final verified task binding is missing; the task has to be bound again.', 'final_binding_missing'],
    ['Project management made no change to the development work; the next decision waits for a change or the recovery interval.', 'management_unchanged'],
    ['Project coordination error: The connection was closed.', 'coordination_error'], [STANDSTILL, 'no_progress']]) for (const [minutes, answer] of [[9, 'waiting'], [11, 'resumed']]) await apart(db, async () => {
    await stopped(db, ids, detail, {minutes, rounds: 1});
    await put(db, `update public.project_events e set data=e.data||jsonb_build_object('managementState',public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id)))
      from public.work_projects p where p.id=$1 and e.project_id=p.id and e.event='block'`, [ids.project]);
    const result = await resume(db, ids.project);
    assert.deepEqual([result[answer], result.kind, result.round, result.reason, (await project(db, ids.project)).phase], [true, kind, 2, undefined, 'development'], detail);
  });
});

test('as many rounds as the plan has coding cycles send it back to its writer, an outage outside the coding never does', async () => {
  const {db, ids} = await planned({run: OVER});
  const authority = await scalar(db, 'select id from public.developer_standing_authorizations where project_id=$1', [ids.project]);
  // Null: the plan stayed and the project goes on under it. Otherwise the findings that its writer gets.
  const after = (detail, rounds, more = () => {}) => apart(db, async () => {
    await stopped(db, ids, detail, {rounds}); await more();
    const result = await resume(db, ids.project), p = await project(db, ids.project), findings = await returned(db, ids);
    assert.deepEqual([result.resumed, result.round, p.status], [true, rounds + 1, 'running'], detail);
    if (findings) assert.deepEqual(result, {resumed: true, projectId: ids.project, kind: result.kind, prepared: 'plan', round: rounds + 1, standingAuthorizationId: authority});
    else assert.deepEqual([result.prepared, p.approved_hash, p.detail], [undefined, ids.scope, CONTINUES]);
    return findings || null;
  });
  const phase = (name, more = '') => () => set(db, ids, `phase='${name}',verified_sha=repeat('ab',20),milestone_index=1,active_mission_id=null,preview='{"headSha":"${'ab'.repeat(20)}","statusId":"1001","deploymentId":"2002","browserAcceptance":{"passed":true}}'${more}`);
  const all = (...steps) => async () => { for (const one of steps) await one(); };
  const refusedPackage = (more = '') => () => put(db, `update public.project_work_packages set status='rejected',findings='["The board is clipped."]',evidence='{}'${more} where id=$1`, [ids.package]);
  assert.equal(await after(UNNAMED, 7), null);
  assert.deepEqual(await after(UNNAMED, 8), [UNNAMED]);
  assert.deepEqual(await after(STANDSTILL, 8), [STANDSTILL]);
  assert.equal(await after(UNNAMED, 2, () => set(db, ids, 'max_cycles=3')), null);
  assert.deepEqual(await after(UNNAMED, 3, () => set(db, ids, 'max_cycles=3')), [UNNAMED]);
  assert.equal(await after(UNNAMED, 8, () => approval(db, ids)), null, 'its coding run is still at work');
  for (const name of ['delivery', 'browser_check', 'assessment']) {
    assert.equal(await after('GitHub is not reachable.', 8, phase(name)), null, name);
    assert.deepEqual(await after('GitHub is not reachable.', 8, all(phase(name), refusedPackage())), ['The board is clipped.'], name);
    assert.equal(await after('GitHub is not reachable.', 7, all(phase(name), refusedPackage())), null, name);
    assert.equal(await after('GitHub is not reachable.', 8, all(phase(name), refusedPackage(",scope_hash='an earlier plan'"))), null, name);
  }
  // Without a Preview, before the deployed check or before the end, the finding is what the next version has to bring. An assessment that is at work waits for none.
  for (const name of ['delivery', 'assessment']) {
    assert.equal(await after(STANDSTILL, 7, phase(name)), null, name);
    assert.deepEqual(await after(STANDSTILL, 8, phase(name)), [PREVIEW], name);
  }
  for (const [state, findings] of [['refused', null], ['completed', [PREVIEW]]]) assert.deepEqual(await after(STANDSTILL, 8, all(phase('assessment'),
    () => put(db, 'select public.fixture_lifecycle_mission($1,$2,true)', [ids, state]))), findings, state);
  // A mission that he stopped stays so when its plan goes back.
  await apart(db, async () => {
    await put(db, "update public.agent_missions set status='stopped',updated_at=now()-interval '20 hours' where id=$1", [ids.developmentMission]);
    await happened(db, ids, 'resume', {}, 1100); await stopped(db, ids, UNNAMED, {rounds: 8});
    assert.deepEqual([(await resume(db, ids.project)).prepared, (await mission(db, ids.developmentMission)).status], ['plan', 'stopped']);
  });
  // Why the last answer of a manager was refused, when it was asked under this plan.
  const asked = (missionDetail, minutes) => () => happened(db, ids, 'standing_management_retry', {missionDetail}, minutes), refusals = [asked('The command named no worker.', 900), asked('The contract names no file.', 800), asked('', 700)];
  assert.deepEqual(await after(UNNAMED, 8, all(...refusals, () => put(db, "update public.project_events set data=data||'{\"kind\":\"x\"}',event='standing_project_hold' where project_id=$1 and event='standing_project_retry' and (data->>'round')::integer>5", [ids.project]))), ['The contract names no file.']);
  assert.deepEqual(await after(UNNAMED, 8, asked('Of an earlier plan.', 11 * 24 * 60)), [UNNAMED]);
});

test('a manager whose answers were refused is asked again after the same pause, and its last refusal goes to the writer of the plan', async () => {
  const {db, ids} = await planned({run: OVER}), session = await uuid(db), refusal = 'The command named no worker.';
  await put(db, `insert into public.agent_missions(id,objective,team,status,detail,token_allowance,deadline,project_id,project_kind,project_evidence)
    select $1,'Decide.',team,'blocked',$2,60000,deadline,project_id,'management',jsonb_build_object('organizationNodeId',$3::text,'previousMissionId',$4::text) from public.agent_missions where id=$5`, [session, refusal, ids.root, ids.developmentMission, ids.plan]);
  await set(db, ids, `active_mission_id='${session}'`);
  const round = (rounds, minutes) => apart(db, async () => { await stopped(db, ids, BOUND, {rounds, minutes}); return resume(db, ids.project); });
  for (const [rounds, pause] of [[0, 5], [2, 20]]) assert.deepEqual([(await round(rounds, pause - 1)).waiting, (await round(rounds, pause + 1)).round], [true, rounds + 1]);
  // The last round asks once more; why its answer was refused is what the next version of the plan gets.
  await stopped(db, ids, BOUND, {rounds: 7});
  const result = await resume(db, ids.project), [{data}] = await events(db, ids.project, 'standing_management_retry');
  assert.deepEqual([result.resumed, result.kind, result.managerId, result.round, result.prepared], [true, 'management_retry_bound', ids.root, 8, undefined]);
  assert.deepEqual([data.kind, data.managerId, data.missionId, data.missionDetail, data.round, (await project(db, ids.project)).detail], ['management_retry_bound', ids.root, session, refusal, 8, CONTINUES]);
  await put(db, "update public.project_events set created_at=created_at-interval '2 hours' where project_id=$1", [ids.project]);
  await stopped(db, ids, BOUND, {minutes: 61});
  assert.equal((await resume(db, ids.project)).prepared, 'plan');
  assert.deepEqual(await returned(db, ids), [refusal]);
});

const back = (db, ids, reason, findings = []) => scalar(db, 'select public.project_org_return_plan($1,$2,$3)', [ids.project, reason, JSON.stringify(findings)]);
test('a plan that goes back keeps everything that is finished and hands every finding about it to its writer', async () => {
  const {db, ids} = await planned({run: OVER}), other = {assessment: await uuid(db), plan: await uuid(db), verified: await uuid(db), waiting: await uuid(db), refused: await uuid(db), next: await uuid(db), foreign: await uuid(db)}, foreign = {project: await uuid(db)};
  await stopped(db, ids, UNNAMED, {rounds: 1});
  await set(db, ids, "verified_sha=repeat('cd',20),cycles=3,milestone_index=1,failures=4,impediment='{\"kind\":\"blocked\"}',lease=gen_random_uuid(),lease_until=now(),progress_signature='x',progress_since=now()");
  // What the work under this plan has shown, and what belongs to an earlier plan or says nothing.
  const long = 'A long finding. '.repeat(200);
  await put(db, "insert into public.project_work_packages select (jsonb_populate_record(w,o)).* from public.project_work_packages w,(values(jsonb_build_object('id',$2::uuid,'scope_hash','an earlier plan','findings',jsonb_build_array('Of an earlier package.'))),(jsonb_build_object('id',$3::uuid,'milestone_index',7,'findings','No list.'::text))) n(o) where w.id=$1", [ids.package, other.refused, other.next]);
  await put(db, "update public.project_work_packages set status='rejected',findings='[\"The board is clipped.\",\" \",\"Moves do not alternate.\"]' where id=$1", [ids.package]);
  for (const [event, data, minutes] of [['retry', {scopeHash: ids.scope, findings: ['The board is clipped.']}, 60], ['retry', {scopeHash: 'an earlier plan', findings: ['Of an earlier plan.']}, 50],
    ['retry', {scopeHash: ids.scope, findings: 'No list.'}, 45], ['package_repair_unavailable', {packageId: ids.package, findings: [long]}, 40], ['package_repair_unavailable', {packageId: other.refused, findings: ['Of a package of an earlier plan.']}, 30],
    ['child', {scopeHash: ids.scope, findings: ['Of no check.']}, 20]]) await happened(db, ids, event, data, minutes);
  await happened(db, foreign, 'retry', {scopeHash: ids.scope, findings: ['Of another project.']});
  await put(db, `update public.project_runs set outcome='{"detail":"No commit."}' where mission_id=$1`, [ids.developmentMission]);
  // An assessment whose review still waits, a run with a verified commit, and the run of an earlier plan.
  for (const [id, kind, status, ordinal, outcome] of [[other.assessment, 'assessment', 'blocked', 2, null], [other.verified, 'development', 'completed', 3, {head: 'cd'.repeat(20)}], [other.plan, 'specification', 'completed', -1, {superseded: true, reason: 'plan_refused'}]]) {
    await put(db, 'insert into public.agent_missions select (jsonb_populate_record(m,jsonb_build_object(\'id\',$2::uuid,\'project_kind\',$3::text,\'status\',$4::text))).* from public.agent_missions m where m.id=$1', [ids.plan, id, kind, status]);
    await put(db, "insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome) values($1,$2,$3,$4,0,'{}',$5)", [ids.project, id, kind, ordinal, outcome && JSON.stringify(outcome)]);
  }
  await put(db, "insert into public.agent_missions select (jsonb_populate_record(m,jsonb_build_object('id',$2::uuid,'project_id',$3::uuid))).* from public.agent_missions m where m.id=$1", [ids.developmentMission, other.foreign, foreign.project]);
  const jobs = {};
  for (const [name, of, status] of [['earlier', other.verified, 'queued'], ['foreign', other.foreign, 'queued'], ['queued', other.assessment, 'queued'], ['awaiting', other.assessment, 'awaiting_approval'], ['failed', other.assessment, 'failed'], ['done', other.assessment, 'completed'], ['compose', ids.developmentMission, 'queued'], ['planning', ids.plan, 'queued']]) {
    jobs[name] = await uuid(db);
    await put(db, "insert into public.mission_assignments select (jsonb_populate_record(j,jsonb_build_object('id',$2::uuid,'mission_id',$3::uuid,'job_key',$4::text,'role','review','status',$5::text,'lease',gen_random_uuid(),'lease_until',now()))).* from public.mission_assignments j where j.id=$1", [ids.developmentJob, jobs[name], of, name, status]);
  }
  const kept = await records(db), others = await one(db, 'select * from public.project_runs where mission_id=$1', [other.plan]);

  assert.equal(await back(db, ids, 'a_reason', ['The board is clipped.', 'What the last run has shown.']), true);
  const p = await project(db, ids.project), findings = [...(await runOf(db, ids.plan)).outcome.findings];
  assert.deepEqual([p.status, p.phase, p.spec, p.approved_hash, p.approval_hash, p.active_mission_id, p.milestone_index, p.cycles, p.failures, p.lease, p.lease_until, p.progress_signature, p.progress_since, p.impediment, p.detail, p.verified_sha, p.baseline_sha],
    ['running', 'specification', null, null, null, null, 0, 0, 0, null, null, null, null, null, REVISED, 'cd'.repeat(20), '12'.repeat(20)]);
  assert.deepEqual([findings.slice(0, 2).sort(), findings.slice(2)], [['The board is clipped.', 'What the last run has shown.'], [long.slice(0, 2000), 'Moves do not alternate.']], 'the newest first, each once');
  const {outcome} = await runOf(db, ids.plan), [event] = await events(db, ids.project, 'plan_revision');
  assert.deepEqual({...outcome, planEndedAt: new Date(outcome.planEndedAt)}, {specification_reviewed: true, superseded: true, reason: 'plan_returned', stop: 'a_reason', planEndedAt: event.created_at, verifiedSha: 'cd'.repeat(20), findings});
  assert.deepEqual(event.data, {missionId: ids.plan, reason: 'plan_returned', stop: 'a_reason', phase: 'development', cycles: 3, scopeHash: ids.scope, verifiedSha: 'cd'.repeat(20), findings});
  assert.deepEqual((await texts(db, ids)).at(-1), REVISED);
  for (const [id, had] of [[ids.developmentMission, {detail: 'No commit.'}], [other.assessment]]) assert.deepEqual((await runOf(db, id)).outcome, {...had, superseded: true, reason: 'plan_returned'});
  assert.deepEqual((await runOf(db, other.verified)).outcome, {head: 'cd'.repeat(20)});
  assert.deepEqual(await runOf(db, other.plan), others);
  // Its mission is over, and nothing of the work under it waits any more. Finished and failed work stays as it is.
  assert.equal((await mission(db, ids.developmentMission)).status, 'stopped');
  assert.deepEqual(await jobStates(db, jobs), ['earlier stopped free', 'foreign queued', 'queued stopped free', 'awaiting stopped free', 'failed failed', 'done completed', 'compose stopped free', 'planning queued']);
  const after = await records(db), changed = Object.keys(kept).filter(name => JSON.stringify(kept[name].map(r => JSON.stringify(r)).sort()) !== JSON.stringify(after[name].map(r => JSON.stringify(r)).sort()));
  assert.deepEqual(changed, ['agent_missions', 'fixture_published', 'mission_assignments', 'project_events', 'project_runs', 'work_projects']);
  assert.equal(await back(db, ids, 'a_reason'), false, 'a plan goes back once');
});

test('at most twenty findings go back with a plan, the text of the stop stands for none, and only the approved plan of a covered project goes back', async () => {
  const {db, ids} = await planned({run: OVER});
  await stopped(db, ids);
  await apart(db, async () => {
    for (let i = 1; i <= 21; i++) await happened(db, ids, 'retry', {scopeHash: ids.scope, findings: [`Finding ${i}.`]}, i);
    assert.equal(await back(db, ids, 'a_reason'), true);
    assert.deepEqual((await runOf(db, ids.plan)).outcome.findings, Array.from({length: 20}, (_, i) => `Finding ${i + 1}.`));
  });
  await apart(db, async () => {
    await set(db, ids, "detail=repeat('x',3000)");
    assert.equal(await back(db, ids, 'a_reason'), true);
    assert.deepEqual((await runOf(db, ids.plan)).outcome.findings, ['x'.repeat(2000)]);
  });
  const whether = change => apart(db, async () => { await change(); const before = await records(db), answer = await back(db, ids, 'a_reason'); if (!answer) assert.deepEqual(await records(db), before); return answer; });
  for (const phase of ['development', 'delivery', 'browser_check', 'assessment']) for (const status of ['blocked', 'running']) assert.equal(await whether(() => set(db, ids, `phase='${phase}',status='${status}'`)), true, phase);
  for (const [name, change] of [...['research', 'specification', 'approval'].map(phase => [phase, `phase='${phase}'`]), ...['paused', 'stopped', 'completed', 'failed', 'awaiting_input', 'awaiting_approval'].map(status => [status, `status='${status}'`]),
    ['its time is over', "deadline=now()-interval '1 minute'"], ['no approved plan', 'approved_hash=null'], ['no plan', 'approved_hash=null,approval_hash=null'], ['another plan was approved', "approval_hash=repeat('f',64)"], ['not an organization', 'organization_version=0,max_missions=16']])
    assert.equal(await whether(() => set(db, ids, change)), false, name);
  assert.equal(await whether(() => approval(db, ids)), false, 'a coding run is at work');
  assert.equal(await whether(() => put(db, "delete from public.project_runs where kind='specification' and project_id=$1", [ids.project])), false, 'no run of a plan mission');
  assert.equal(await whether(() => put(db, 'delete from public.developer_standing_authorizations where project_id=$1', [ids.project])), false, 'not covered');
  assert.equal(await scalar(db, "select public.project_org_return_plan(gen_random_uuid(),'a_reason')"), false);
  // Its mission ends with it, and one that is over already stays as it is.
  for (const [status, then] of [['draft', 'stopped'], ['running', 'stopped'], ['awaiting_approval', 'stopped'], ['completed', 'completed'], ['blocked', 'blocked']]) await apart(db, async () => {
    await put(db, 'update public.agent_missions set status=$2 where id=$1', [ids.developmentMission, status]);
    assert.equal(await back(db, ids, 'a_reason'), true); assert.equal((await mission(db, ids.developmentMission)).status, then);
  });
  // It waits for a word of the owner that is under way, and his next one waits for it: both take the same locks first.
  const locks = (...steps) => apart(db, async () => {
    for (const step of steps) await step();
    return (await db.query("select locktype,classid,objid,mode from pg_locks where pid=pg_backend_pid() and (locktype='advisory' or relation='public.work_projects'::regclass and mode='RowShareLock') order by 1")).rows;
  });
  const his = await locks(() => says(db, ids, 'status'));
  assert.equal(his.length, 2);
  assert.deepEqual(await locks(() => set(db, ids, 'approved_hash=null'), () => back(db, ids, 'a_reason')), his);
});

const REPAIR = 'Final package repair unavailable within its bounded authority: ', IDENTICAL = 'The same acceptance failure remains after targeted repair. No identical repair was started; saved work, findings and usage records are retained.';
const SIZE = 'Start capacity exceeded: the start needs 30000 characters and 24000 fit.';
test('a finding that the work under the plan cannot settle sends the plan back at once', async () => {
  const {db, ids} = await planned({run: OVER});
  const after = (detail, more = () => {}) => apart(db, async () => { await stopped(db, ids, detail); await more(); return {...await resume(db, ids.project), findings: await returned(db, ids) || null, stop: (await runOf(db, ids.plan)).outcome.stop}; });
  const goesBack = async (detail, more, stop, findings, name) => { const r = await after(detail, more); assert.deepEqual([r.resumed, r.prepared, r.round, r.stop, r.findings], [true, 'plan', 1, stop, findings], name ?? detail); };
  const stays = async (detail, more, name) => { const r = await after(detail, more); assert.deepEqual([r.resumed, r.prepared, r.findings], [true, undefined, null], name ?? detail); };
  const failed = (findings, more = '') => () => put(db, `update public.project_work_packages set status='rejected',findings=$2,evidence='{}'${more} where id=$1`, [ids.package, JSON.stringify(findings)]);
  const all = (...steps) => async () => { for (const one of steps) await one(); };

  // A repair that brought the same finding again, or that is no longer possible, whatever the stop was called.
  await goesBack(IDENTICAL, () => happened(db, ids, 'retry', {scopeHash: ids.scope, findings: ['The board is clipped.']}, 200), 'repair_identical_findings', ['The board is clipped.']);
  await goesBack(REPAIR + 'the package attempt limit is reached', failed(['Moves do not alternate.'], ',max_attempts=1'), 'repair_unavailable', ['Moves do not alternate.']);
  await goesBack(REPAIR + 'no single accepted package carries the verified head', () => {}, 'repair_unavailable', [REPAIR + 'no single accepted package carries the verified head']);
  await goesBack(UNNAMED, failed(['Moves do not alternate.'], ',max_attempts=1'), 'repair_unavailable', ['Moves do not alternate.'], 'no repair is left');
  await goesBack(STANDSTILL, all(failed(['Moves do not alternate.'], ',max_attempts=1'), () => set(db, ids, "phase='assessment',active_mission_id=null"), () => happened(db, ids, 'standing_management_retry', {missionDetail: 'The command named no worker.'}, 300), () => happened(db, ids, 'browser', {}, 290)),
    'repair_unavailable', ['Moves do not alternate.'], 'nothing else is told besides');
  await stays(UNNAMED, failed(['Moves do not alternate.']), 'a repair is left');
  await stays(UNNAMED, failed(['Moves do not alternate.'], ",max_attempts=1,scope_hash='an earlier plan'"), 'a package of an earlier plan');
  await stays(UNNAMED, () => put(db, 'update public.project_work_packages set max_attempts=1 where id=$1', [ids.package]), 'a package that waits for no repair');
  // Only the record of its usage is not complete yet: the next round looks again.
  const call = () => put(db, `insert into public.benchmark_budget_calls(id,account_id,request_key,model,reserved_tokens,state) values(gen_random_uuid(),$1,'a request','fixture-model',10,'reserved')`, [ids.account]);
  await stays(REPAIR + 'package usage is not yet settled', all(failed(['Moves do not alternate.']), call));
  await stays(UNNAMED, all(failed(['Moves do not alternate.']), call), 'its usage is not settled');

  // Only a person can answer an open question about the requirements; the next version of the plan asks it.
  const asks = (clarification, more = '') => all(() => put(db, `update public.agent_missions set status='blocked' where id=$1`, [ids.developmentMission]),
    () => put(db, `update public.mission_assignments set result=$2${more} where id=$1`, [ids.developmentJob, JSON.stringify({clarification})]));
  const question = 'May a player take back a move?';
  await goesBack(UNNAMED, asks({question, essential: true}), 'question', [question]);
  await stays(UNNAMED, asks({question, essential: false}), 'the question is not essential');
  await stays(UNNAMED, asks({question: ' ', essential: true}), 'nothing is asked');
  await stays(UNNAMED, all(asks({question, essential: true}), () => put(db, `update public.agent_missions set status='completed' where id=$1`, [ids.developmentMission])), 'the mission came to its result');
  await stays(UNNAMED, all(asks({question, essential: true}), () => put(db, 'update public.mission_assignments set mission_id=$2 where id=$1', [ids.developmentJob, ids.plan])), 'the question of an earlier mission');

  // A start that does not fit is measured again once. When it is refused again under the same plan, the plan has to become smaller.
  const refusedStart = (minutes, kind = 'start_capacity') => () => happened(db, ids, 'standing_project_hold', {kind, reason: 'the start does not fit its limits'}, minutes);
  const measured = await after(SIZE);
  assert.deepEqual([measured.attest, measured.kind, measured.phase, measured.findings], [true, 'start_capacity', 'development', null]);
  await goesBack(SIZE, refusedStart(120), 'start_capacity', [SIZE]);
  for (const event of ['approve', 'child', 'retry']) assert.equal((await after(SIZE, all(refusedStart(120), () => happened(db, ids, event, {}, 100)))).attest, true, event);
  assert.equal((await after(SIZE, refusedStart(120, 'management_evidence'))).attest, true);
  await stays(UNNAMED, refusedStart(120), 'another stop');
});

test('research and an assessment without a result make room for new ones, a refused product goes to its manager', async () => {
  const {db, ids} = await planned({phase: 'assessment'}), state = {};
  for (const role of ['compose', 'review', 'revise', 'waiting']) state[role] = await uuid(db);
  const lifecycle = await uuid(db);
  await put(db, `insert into public.agent_missions(id,objective,team,status,detail,token_allowance,deadline,project_id,project_kind,project_evidence) select $2,'Assess.',m.team,'blocked','An assignment exhausted recovery attempts.',60000,now()+interval '1 hour',m.project_id,'assessment','{}' from public.agent_missions m where m.id=$1`, [ids.plan, lifecycle]);
  await put(db, "insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding) values($1,$2,'assessment',2,1,'{}')", [ids.project, lifecycle]);
  for (const [key, status] of [['compose', 'completed'], ['review', 'failed'], ['revise', 'queued'], ['waiting', 'awaiting_approval']]) await put(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,status,attempts,lease,lease_until) values($1,$2,$3,'review',$4,'Look.',$5,1,gen_random_uuid(),now())`,
    [state[key], lifecycle, key, ids.agents.reviewer, status]);
  await set(db, ids, `active_mission_id='${lifecycle}'`);
  const after = (change, detail) => apart(db, async () => {
    await stopped(db, ids, detail); await change?.();
    const result = await resume(db, ids.project), p = await project(db, ids.project);
    assert.equal((await events(db, ids.project, 'standing_project_retry')).at(-1).data.activeMissionId, p.active_mission_id);
    return {resumed: result.resumed, active: p.active_mission_id, outcome: (await runOf(db, lifecycle)).outcome, mission: (await mission(db, lifecycle)).status, phase: p.phase, scope: p.approved_hash,
      jobs: await jobStates(db, state)};
  });
  const replaced = {resumed: true, active: null, outcome: {superseded: true, reason: 'mission_replaced', detail: UNNAMED}, mission: 'blocked', jobs: ['compose completed', 'review failed', 'revise stopped free', 'waiting stopped free']};
  const stays = {resumed: true, active: lifecycle, outcome: null, jobs: ['compose completed', 'review failed', 'revise queued', 'waiting awaiting_approval']};
  const as = columns => () => put(db, `update public.agent_missions set ${columns} where id=$1`, [lifecycle]);
  assert.deepEqual(await after(), {...replaced, phase: 'assessment', scope: ids.scope});
  assert.equal((await after(null, 'x'.repeat(3000))).outcome.detail, 'x'.repeat(2000));
  // Also one that he stopped himself, once he has said "resume".
  assert.deepEqual(await after(async () => { await as("status='stopped',updated_at=now()-interval '5 hours'")(); await happened(db, ids, 'resume', {}, 240); }), {...replaced, phase: 'assessment', scope: ids.scope});
  assert.deepEqual(await after(async () => { await as("project_kind='research'")(); await set(db, ids, "phase='research',approved_hash=null,approval_hash=null,spec=null,verified_sha=null"); }), {...replaced, phase: 'research', scope: null});
  for (const status of ['running', 'completed', 'awaiting_approval']) assert.deepEqual(await after(as(`status='${status}'`)), {...stays, mission: status, phase: 'assessment', scope: ids.scope}, status);
  for (const kind of ['management', 'organization_work', 'research', 'development']) assert.deepEqual(await after(as(`project_kind='${kind}'`)), {...stays, mission: 'blocked', phase: 'assessment', scope: ids.scope}, kind);
  assert.deepEqual(await after(async () => { await as("project_kind='development'")(); await set(db, ids, "phase='development'"); }), {...stays, mission: 'blocked', phase: 'development', scope: ids.scope});

  // The review found the product wanting. Whatever stopped the project afterwards, its findings reach the manager of the work.
  for (const detail of [UNNAMED, 'Project coordination error: The connection was closed.']) {
    const {db} = await copy(), ids = await seed(db, {shape: 'direct'});
    for (const status of ['running', 'blocked', 'paused', 'completed', 'failed']) assert.equal(await apart(db, async () => { await set(db, ids, `status='${status}'`); return await scalar(db, "select public.project_org_independent_failure($1,'assessment_review')", [ids.project]) !== null; }), ['running', 'blocked'].includes(status), status);
    await stopped(db, ids, detail);
    assert.equal((await resume(db, ids.project)).resumed, true);
    assert.equal((await project(db, ids.project)).active_mission_id, ids.assessment, detail);
    await tick(db);
    const {status, findings} = await pkg(db, ids.package);
    assert.deepEqual([status, findings], ['rejected', ['requirement-narrow-screen: The board is still clipped at 390px width']]);
  }
});

test('deployed checks without a result are carried out again, a finished one keeps its result', async () => {
  const {db, ids} = await planned({phase: 'browser_check'}), old = '2026-01-01T00:00:00.000Z';
  const unit = (purpose, unit, status, result, of = ids.project) => put(db, `insert into public.deployed_acceptance_units(project_id,purpose,head_sha,deployment_id,status_id,contract_hash,engine_version,unit,status,attempts,reason,result,first_attempt_at)
    values($1,$2,repeat('ab',20),2002,1001,repeat('c',64),'1',$3,$4,1,$5,$6,$7)`, [of, purpose, unit, status, status === 'complete' ? null : 'navigation', result && JSON.stringify(result), old]);
  await unit('browser_check', 'scenario-matrix:wide:0', 'inconclusive', null, await uuid(db));
  for (const purpose of ['browser_check', 'assessment_visual', 'release_preview']) {
    await unit(purpose, 'scenario-matrix:narrow:0', 'complete', {check: {passed: false}}); await unit(purpose, 'scenario-matrix:narrow:1', 'complete', {check: {passed: true}}); await unit(purpose, 'scenario-matrix:wide:0', 'inconclusive', null);
  }
  const left = phase => apart(db, async () => {
    await set(db, ids, `phase='${phase}'`); await stopped(db, ids); assert.equal((await resume(db, ids.project)).resumed, true);
    return (await db.query("select purpose||' '||unit||' '||(result->'check'->>'passed')||case when first_attempt_at=$1 then ' old' else ' anew' end u from public.deployed_acceptance_units order by 1", [old])).rows.map(r => r.u);
  });
  const release = ['release_preview scenario-matrix:narrow:0 false old', 'release_preview scenario-matrix:narrow:1 true old'];
  const again = ['assessment_visual scenario-matrix:narrow:0 false anew', 'assessment_visual scenario-matrix:narrow:1 true anew', 'browser_check scenario-matrix:narrow:0 false anew', 'browser_check scenario-matrix:narrow:1 true anew', null, null, ...release];
  for (const phase of ['browser_check', 'assessment']) assert.deepEqual((await left(phase)).sort(), [...again].sort(), phase);
  assert.equal((await left('delivery')).length, 10);
});

test('a coding run is at work until twice its longest time has passed since its approval or its grant', async () => {
  const {db, ids} = await planned(), other = await uuid(db);
  const works = change => apart(db, async () => { await change?.(); return atWork(db, ids); });
  const approved = columns => () => put(db, `update public.benchmark_native_spending_approvals set ${columns} where id=$1`, [ids.approval]);
  const granted = hours => () => put(db, `insert into public.benchmark_execution_grants(token_digest,account_id,owner_actor_id,protocol_digest,repository,model,execution_epoch,deadline,project_id,mission_assignment_id,developer_approval_id,created_at)
    values(repeat('b',64),$1,$2,repeat('a',64),'example/demo-game','fixture-model',1,now()+interval '1 day',$3,$4,$5,now()-$6*interval '1 hour')`, [ids.account, ids.actor, ids.project, ids.developmentJob, ids.approval, hours]);
  const since = hours => approved(`created_at=now()-${hours}*interval '1 hour'`);
  for (const status of ['draft', 'running', 'pending', 'completed', 'failed', 'blocked', 'dispatching', 'submitted', 'ready']) for (const [external, sent] of [['{}', false], ['{"attempted":true}', true]])
    assert.equal(await works(() => put(db, 'update public.agent_tasks set status=$2,external=$3 where id=$1', [ids.developmentJob, status, external])), ['submitted', 'running'].includes(status) || status === 'dispatching' && sent, status + ' ' + external);
  assert.equal(await works(() => put(db, "update public.agent_tasks set kind='general' where id=$1", [ids.developmentJob])), false);
  // Its approval states that a run takes at most four hours.
  for (const [hours, answer] of [[7.9, true], [8.1, false]]) assert.equal(await works(since(hours)), answer, `${hours} hours`);
  for (const [hours, answer] of [[1.9, true], [2.1, false]]) assert.equal(await works(approved(`created_at=now()-${hours}*interval '1 hour',developer_authority=jsonb_set(developer_authority,'{delivery,native,run,timeoutSeconds}','3600')`)), answer, `${hours} hours of one`);
  for (const [hours, answer] of [[7.9, true], [8.1, false]]) assert.equal(await works(async () => { await since(20)(); await granted(hours)(); }), answer, `granted ${hours} hours ago`);
  assert.equal(await works(async () => { await since(1)(); await granted(20)(); }), true, 'the later of both');
  assert.equal(await works(approved("deadline=now()-interval '1 minute'")), false, 'its approval has ended');
  assert.equal(await works(approved('revoked_at=now()')), false);
  assert.equal(await works(async () => { await since(20)(); await approval(db, ids); }), true, 'a later approval');
  // It is the time of the clock that counts, not that of a pass over many projects.
  assert.equal(await works(async () => { await approved("created_at=now()-interval '8 hours'+interval '50 milliseconds'")(); await db.query('select pg_sleep(0.1)'); }), false, 'it ended during the pass');
  // An approval that states no time holds until its own end.
  const stateless = "developer_authority=developer_authority-'delivery',created_at=now()-interval '20 hours'";
  assert.equal(await works(approved(stateless)), true);
  assert.equal(await works(approved(stateless + ",deadline=now()-interval '1 minute'")), false);
  assert.equal(await works(approved(`task_id='${other}',mission_assignment_id='${other}'`)), false, 'the approval of another task');
  // Any mission of the project counts, and only one of the project.
  assert.equal(await works(() => set(db, ids, 'active_mission_id=null')), true);
  assert.equal(await works(() => put(db, "update public.agent_missions set status='stopped' where id=$1", [ids.developmentMission])), true);
  assert.equal(await works(() => put(db, 'update public.agent_missions set project_id=$2 where id=$1', [ids.developmentMission, other])), false);
});

const ended = (db, ids) => scalar(db, 'select public.project_coding_plan_ended($1)', [ids.developmentJob]);
const says = (db, ids, word, hash = null) => scalar(db, 'select public.control_work_project($1,$2,$3,$4,$5,$6)', [ids.project, ids.actor, ids.chat, word, word, hash]);
test("the owner's stop of a mission holds until he says resume, and then waits for the run that is at work", async () => {
  const {db, ids} = await planned();
  assert.equal((await scalar(db, "select public.control_mission($1,'stop')", [ids.developmentMission])).status, 'stopped');
  const text = 'A project milestone is blocked: Stopped. No new work will be dispatched. An in-flight provider or accepted GitHub job may still finish.';
  await put(db, "update public.agent_missions set updated_at=now()-interval '3 hours' where id=$1", [ids.developmentMission]);
  await stopped(db, ids, text, {rounds: 9});
  const holds = {waiting: true, kind: 'held_by_owner'};
  assert.deepEqual([await held(db, ids.project), await resume(db, ids.project)], ['held_by_owner', holds]);
  await apart(db, async () => {
    // Not even a run that ended where it began sends his plan back meanwhile.
    await put(db, 'update public.benchmark_native_spending_approvals set created_at=now()-interval \'10 hours\'');
    await put(db, `update public.agent_tasks set status='blocked',external=$2 where id=$1`, [ids.developmentJob, JSON.stringify(receipt({stages: ['build']}))]);
    await approval(db, ids, {...began(['build']), ago: 9, run: '7'});
    assert.equal(await ended(db, ids), false);
    await put(db, "update public.agent_missions set status='running' where id=$1", [ids.developmentMission]);
    assert.equal(await ended(db, ids), true, 'only his stop held it');
  });

  assert.equal((await says(db, ids, 'resume')).status, 'running');
  await stopped(db, ids, text);
  assert.deepEqual([await held(db, ids.project), await resume(db, ids.project)], ['held_by_owner', holds], 'its run is still at work');
  await put(db, "update public.benchmark_native_spending_approvals set created_at=now()-interval '10 hours'");
  // The work that keeps its developer from another task of the same project.
  const busy = async () => Number(await scalar(db, 'select public.active_managed_work($1,$2)', [ids.agents.developer, ids.decisionJob]));
  assert.equal(await held(db, ids.project), null);
  assert.equal(await busy(), 1);
  const result = await resume(db, ids.project);
  assert.deepEqual([result.resumed, result.kind, result.round, result.prepared], [true, 'stopped', 1, undefined]);
  assert.deepEqual([(await mission(db, ids.developmentMission)).status, (await task(db, ids.developmentJob)).status, await busy(), (await project(db, ids.project)).status], ['blocked', 'blocked', 0, 'running']);
});

test('a coding task of a mission that is over is closed once its run cannot be at work any more, and no other', async () => {
  const {db, ids} = await planned({run: OVER});
  const after = (missionStatus, taskStatus, more = () => {}) => apart(db, async () => {
    await put(db, 'update public.agent_missions set status=$2 where id=$1', [ids.developmentMission, missionStatus]);
    await put(db, 'update public.agent_tasks set status=$2 where id=$1', [ids.developmentJob, taskStatus]);
    await stopped(db, ids); await more(); assert.equal((await resume(db, ids.project)).resumed, true);
    return (await task(db, ids.developmentJob)).status;
  });
  for (const over of ['blocked', 'completed']) for (const status of ['pending', 'running', 'dispatching', 'submitted']) assert.equal(await after(over, status), 'blocked', over + ' ' + status);
  for (const alive of ['running', 'awaiting_approval']) assert.equal(await after(alive, 'submitted'), 'submitted', alive);
  for (const status of ['ready', 'completed', 'failed', 'draft']) assert.equal(await after('blocked', status), status);
  assert.equal(await after('blocked', 'submitted', () => approval(db, ids)), 'submitted', 'its run is at work');
  assert.equal(await after('blocked', 'submitted', () => put(db, "update public.agent_tasks set kind='general' where id=$1", [ids.developmentJob])), 'submitted');
  // The mission is not the active one any more, or not one of this project.
  const past = () => set(db, ids, 'active_mission_id=null');
  assert.equal(await after('blocked', 'submitted', past), 'blocked');
  assert.equal(await after('blocked', 'submitted', async () => { await past(); await put(db, 'update public.agent_missions set project_id=gen_random_uuid() where id=$1', [ids.developmentMission]); }), 'submitted');
});

test('only a no of the owner or a newer finished version holds a covered project', async () => {
  const {db, ids} = await planned({run: OVER});
  const holds = (...steps) => apart(db, async () => { for (const step of steps) await step(); return held(db, ids.project); });
  const event = (name, minutes, data = {}, of = ids) => () => happened(db, of, name, data, minutes), neighbour = {...ids, project: await uuid(db), developmentJob: await uuid(db)};
  const missionStopped = minutes => () => put(db, "update public.agent_missions set status='stopped',updated_at=now()-$2*interval '1 minute' where id=$1", [ids.developmentMission, minutes]);
  assert.equal(await holds(), null);
  for (const status of ['draft', 'running', 'awaiting_approval', 'completed', 'blocked']) assert.equal(await holds(() => put(db, 'update public.agent_missions set status=$2 where id=$1', [ids.developmentMission, status])), null, status);
  assert.equal(await holds(missionStopped(10)), 'held_by_owner');
  assert.equal(await holds(missionStopped(10), () => set(db, ids, 'active_mission_id=null')), null, 'a mission of the past');
  assert.equal(await holds(missionStopped(10), event('resume', 20)), 'held_by_owner');
  assert.equal(await holds(missionStopped(10), event('resume', 10)), 'held_by_owner', 'both in one moment');
  assert.equal(await holds(missionStopped(10), event('resume', 9)), null);
  for (const word of ['note', 'answer', 'approve', 'amend']) assert.equal(await holds(missionStopped(10), event(word, 9)), 'held_by_owner', word);

  // His refusal of a coding run: the newest decision about it counts.
  const decided = (decision, minutes, digit = 'd', of = ids.developmentJob) => async () => {
    await put(db, "insert into public.benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,created_at,expires_at) values(repeat($1,64),$2,$3,$4,'x','x','{}','{}',now()-interval '1 day',now()+interval '1 day')", [digit, ids.owner, of, ids.project]);
    await put(db, "insert into public.benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id,created_at) values(repeat($1,64),$2,$3,$4,now()-$5*interval '1 minute')", [digit, ids.owner, decision, decision === 'approved' ? ids.approval : null, minutes]);
  };
  assert.equal(await holds(decided('rejected', 10)), 'held_by_owner');
  assert.equal(await holds(decided('approved', 10)), null);
  assert.equal(await holds(decided('rejected', 10), decided('approved', 5, 'e')), null);
  assert.equal(await holds(decided('approved', 10), decided('rejected', 5, 'e')), 'held_by_owner');
  assert.equal(await holds(decided('rejected', 10), event('resume', 5)), null);
  assert.equal(await holds(decided('rejected', 10), () => set(db, ids, 'active_mission_id=null')), null, 'a run of an earlier mission');
  assert.equal(await holds(decided('rejected', 10), () => put(db, "update public.mission_assignments set role='work' where id=$1", [ids.developmentJob])), null, 'no coding job');

  // A release that a person ended, and his word about a finished product.
  const failedRelease = (reason, minutes, state = 'failed', of = ids) => () => put(db, `insert into public.project_releases(project_id,verified_sha,task_id,issue_number,repository,development_run_id,scope_prefixes,scope_hash,contract_hash,authorization_id,state,failure_reason,failed_from,failed_at,closed_at)
    values($1,repeat('ab',20),$2,7,'example/demo-game',4242,'["app/demo/"]',$3,repeat('c',64),gen_random_uuid(),$4,$5,'qualifying',now()-$6*interval '1 minute',now())`, [of.project, of.developmentJob, ids.scope, state, reason, minutes]);
  for (const [reason, answer] of [['cancelled_by_operator', 'held_by_owner'], ['pull_request_not_open', 'held_by_owner'], ['qualification_timeout', null], ['base_moved', null]]) {
    assert.equal(await holds(failedRelease(reason, 10)), answer, reason);
    assert.equal(await holds(failedRelease(reason, 10), event('resume', 5)), null, reason);
  }
  assert.equal(await holds(failedRelease('cancelled_by_operator', 10, 'requested')), null, 'it runs again');
  for (const word of ['stop', 'pause']) for (const [status, answer] of [['completed', 'held_by_owner'], ['running', null], ['blocked', null]]) assert.equal(await holds(event(word, 10, {previous_status: status})), answer, word + ' ' + status);
  assert.equal(await holds(event('stop', 10, {previous_status: 'completed'}), event('resume', 5)), null);
  assert.equal(await holds(event('stop', 10, {previous_status: 'completed'}), event('resume', 15)), 'held_by_owner');

  // A no or a "resume" about another project says nothing about this one.
  for (const step of [decided('rejected', 10, 'd', neighbour.developmentJob), failedRelease('cancelled_by_operator', 10, 'failed', neighbour), event('stop', 10, {previous_status: 'completed'}, neighbour)]) assert.equal(await holds(step), null);
  assert.equal(await holds(missionStopped(10), event('resume', 5, {}, neighbour)), 'held_by_owner');

  // A newer finished version: made from this one, or with a path that both products use when this one is finished too.
  const version = more => newer(db, ids, more), finished = () => set(db, ids, "status='completed'"), own = ids.project;
  assert.equal(await holds(() => version({from: own})), 'superseded');
  assert.equal(await holds(() => version({from: own}), finished), 'superseded');
  assert.equal(await holds(async () => version({from: await version({from: own, status: 'stopped'})})), 'superseded', 'over two steps');
  assert.equal(await holds(() => version({from: own, status: 'running'})), null, 'it is not finished');
  assert.equal(await holds(() => version({from: own, status: 'running', merged: true})), 'superseded', 'its release is merged');
  assert.equal(await holds(() => version({from: own, status: 'running', merged: 'not yet'})), null);
  assert.equal(await holds(() => version({from: own, status: 'running'}), () => version({merged: true})), null, 'another one is merged');
  assert.equal(await holds(() => version({from: own, minutes: 1})), null, 'it is older');
  assert.equal(await holds(async () => version({from: await uuid(db)})), null, 'made from another one');
  const shares = (paths, answer, own_ = ['app/demo/'], more = {}) => holds(() => version({paths, ...more}), () => set(db, ids, `status='completed',spec=spec||jsonb_build_object('allowedPaths','${JSON.stringify(own_)}'::jsonb)`)).then(found => assert.equal(found, answer, JSON.stringify([paths, own_, more])));
  for (const [paths, answer, own_] of [[['app/demo/'], 'superseded'], [['app/other/', 'app/demo/'], 'superseded'], [['app/demo/page.tsx'], 'superseded'], [['app/'], 'superseded'], [['app/demo'], null], [['app/demonstration/'], null], [['app/other/'], null], [[], null],
    [['lib/a.ts'], 'superseded', ['lib/a.ts']], [['lib/a.ts'], null, ['lib/a.tsx']], [['lib/a.tsx'], null, ['lib/a.ts']], ['app/demo/', null], [['app/demo/'], null, 'app/demo/']]) await shares(paths, answer, own_);
  await shares(['app/demo/'], null, undefined, {repository: await uuid(db)});
  await shares(['app/demo/'], null, undefined, {status: 'running'});
  await shares(['app/demo/'], null, undefined, {minutes: 1});
  for (const status of ['blocked', 'running']) assert.equal(await holds(() => version({paths: ['app/demo/']}), () => set(db, ids, `status='${status}'`)), null, 'only a finished one is held by a path');
  assert.equal(await holds(() => version({paths: ['app/demo/']}), () => set(db, ids, "status='completed',spec=spec-'allowedPaths'")), null);

  // The newer version counts before his word: "resume" does not bring an old one back over it. What is not covered is never held.
  assert.equal(await holds(() => version({from: own}), missionStopped(10), event('resume', 5)), 'superseded');
  assert.equal(await holds(() => version({from: own}), missionStopped(10)), 'superseded');
  for (const step of [() => put(db, 'delete from public.developer_standing_authorizations'), () => set(db, ids, 'organization_version=0,max_missions=16')]) assert.equal(await holds(() => version({from: own}), missionStopped(10), step), null);
  await apart(db, async () => { await version({from: own}); await stopped(db, ids); assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'superseded'}); });
});

// The receipt of a coding run as the service saves it, and the state its approval let it start from.
const receipt = ({kind = 'no_progress', phase = 'repair', stages = ['build'], failures = 2, summary = 'The last run failed.', run = '7'} = {}, stop = kind) =>
  ({attempted: true, receipt: {run_id: run, stop, stopDetail: {kind, phase, verification: {failedStages: stages, failures, summary}}}});
const began = (stages, {failures = 2, nextAction = 'repair', phase = 'coding'} = {}) => ({start: {phase, nextAction, verification: {failedStages: stages, failures}}});
test('a coding run that ends where it or an earlier one began sends the plan back, every other end gets its next run', async () => {
  const {db, ids} = await planned({run: {ago: 48, run: '1'}}), another = await uuid(db);
  // Its runs, the oldest first: the state each one began with, and whether it began at all. The last one that began is number 7.
  const after = (receiptOf, runs, more = () => {}, ending = {}) => apart(db, async () => {
    await put(db, "update public.agent_tasks set status='blocked',external=$2 where id=$1", [ids.developmentJob, JSON.stringify(receipt(receiptOf, ending.stop))]);
    for (const [i, start] of runs.entries()) await approval(db, ids, {ago: 40 - i, ...start, run: start.run === undefined ? String(7 - runs.length + 1 + i) : start.run});
    await more();
    return [await ended(db, ids), (await returned(db, ids)) || null];
  });
  const goesOn = async (name, ...args) => assert.deepEqual(await after(...args), [false, null], name);
  const goesBack = async (name, stages, ...args) => assert.deepEqual(await after(...args), [true, [`A coding run ended with what an earlier run for the same plan had started with (${stages}): The last run failed.`]], name);
  const first = {start: null};
  await goesOn('the first run', {}, [first]);
  await goesOn('it began with code to write', {}, [began(['build'], {nextAction: 'continue'})]);
  await goesOn('fewer failures', {failures: 1}, [first, began(['build'])]);
  await goesOn('another check', {stages: ['tests']}, [first, began(['build'])]);
  await goesOn('one more check', {stages: ['build', 'tests']}, [first, began(['build'])]);
  await goesOn('one check less', {stages: ['build']}, [first, began(['build', 'tests'])]);
  for (const kind of ['run_time_exhausted', 'infrastructure', 'scope_or_authority', 'plan_changed']) await goesOn(kind, {kind}, [first, began(['build'])]);
  await goesOn('the review refuses for the first time', {stages: [], failures: 0}, [first, began([], {failures: 0, nextAction: 'review'})]);
  await goesOn('its last repair is not reviewed yet', {kind: 'plan_exhausted', phase: 'final-review', stages: [], failures: 0}, [first, began([], {failures: 0})]);
  await goesOn('nothing was verified', {stages: null}, [first, began(['build'])]);
  await goesOn('the next run is approved and has not begun', {}, [first, {...began(['build']), run: null}]);
  await goesOn('a later run says nothing about this one', {run: '6'}, [first, began(['build'])]);
  await goesOn('a run of another task began there', {}, [first], () => approval(db, ids, {...began(['build']), ago: 41, task: another}));
  await goesOn('the run of the receipt belongs to another task', {run: '99'}, [first, began(['build'])], () => approval(db, ids, {ago: 9, run: '99', task: another}));

  await goesBack('the same checks and no fewer failures', 'build, tests', {stages: ['tests', 'build']}, [first, began(['build', 'tests'])]);
  await goesBack('more failures', 'build', {failures: 5}, [first, began(['build'])]);
  await goesBack('no repair is left', 'build', {kind: 'plan_exhausted'}, [first, began(['build'])]);
  await goesBack('back where the run before began', 'build', {}, [first, began(['build']), began(['tests'])]);
  await goesBack('its only run began there', 'build', {}, [began(['build'])]);
  await goesBack('the review refuses again', 'every check passes, the review refuses', {stages: [], failures: 0}, [first, began([], {failures: 0})]);
  assert.equal((await after({}, [first, began(['build'])], () => put(db, `update public.agent_tasks set external=jsonb_set(external#-'{receipt,stopDetail}','{receipt,stop}',external#>'{receipt,stopDetail}') where id=$1`, [ids.developmentJob])))[0], true, 'a stop that is saved whole');
  assert.deepEqual((await after({summary: 'x'.repeat(3000)}, [began(['build'])]))[1].map(f => f.length), [2000]);

  // Twelve runs in a row that say nothing about the plan: it stays, and the upkeep of the task owes the next one.
  for (const kind of ['infrastructure', 'scope_or_authority']) await apart(db, async () => {
    await put(db, 'delete from public.benchmark_native_spending_approvals');
    for (let i = 11; i <= 22; i++) {
      await approval(db, ids, {ago: 115 - 5 * i, run: String(i), start: i > 11 ? {phase: 'implementation', nextAction: 'implementation', verification: {passed: false, failedStages: [], failures: 0}} : null});
      await put(db, "update public.agent_tasks set status='blocked',external=$2,updated_at=now() where id=$1", [ids.developmentJob, JSON.stringify({receipt: {outcome: 'BLOCKED', run_id: String(i), stop: kind, stopDetail: {kind, phase: 'implementation', continuable: false, detail: 'See the retained diagnostics.'}}})]);
      assert.equal(await ended(db, ids), false, `${kind}, run ${i}`);
    }
    await happened(db, ids, 'developer_native_dispatch_paused', {taskId: ids.developmentJob, nextAttemptAt: new Date(Date.now() + 6 * 3600e3).toISOString()});
    const p = await project(db, ids.project);
    assert.deepEqual([p.status, p.phase, p.approved_hash, await scalar(db, 'select public.project_delivery_step_owed($1)', [ids.project])], ['running', 'development', ids.scope, true]);
  });

  // Only the coding task of the mission that is active in the development of a covered project, when its run is over.
  for (const [name, change] of [['the task is not over', () => put(db, "update public.agent_tasks set status='submitted' where id=$1", [ids.developmentJob])], ['no coding task', () => put(db, "update public.agent_tasks set kind='general' where id=$1", [ids.developmentJob])],
    ['a mission of the past', () => set(db, ids, 'active_mission_id=null')], ['not in the development', () => set(db, ids, "phase='assessment'")], ['a run is at work', () => approval(db, ids)
      .then(() => put(db, "insert into public.agent_tasks select (jsonb_populate_record(t,jsonb_build_object('id',gen_random_uuid(),'chat_id',gen_random_uuid(),'request_id','another','status','submitted'))).* from public.agent_tasks t where t.id=$1", [ids.developmentJob]))
      .then(async () => { const other = await scalar(db, "select id from public.agent_tasks where request_id='another'"); await put(db, "insert into public.mission_assignments select (jsonb_populate_record(j,jsonb_build_object('id',$2::uuid,'job_key','another'))).* from public.mission_assignments j where j.id=$1", [ids.developmentJob, other]); await approval(db, ids, {task: other}); })],
    ['not covered', () => put(db, 'delete from public.developer_standing_authorizations')], ['a newer version is finished', () => newer(db, ids, {from: ids.project})]])
    await goesOn(name, {}, [began(['build'])], change);
  assert.equal(await scalar(db, 'select public.project_coding_plan_ended(gen_random_uuid())'), false);
});

test('a project that raises keeps no other one from going on, and the answer of the pass names it', async () => {
  const broken = 'This one is broken' + '.'.repeat(400), reason = broken.slice(0, 300);
  const both = async template => {
    const {db, ids} = await planned({template, run: OVER}), other = await seed(db, {shape: 'direct', state: null});
    await stopped(db, ids); await stopped(db, {project: other.project}, 'Project coordination failed', {minutes: 90});
    return {db, first: ids, other};
  };
  const breaks = (db, table, id) => db.query(`create function public.fixture_broken() returns trigger language plpgsql as $$ begin if new.id='${id}' then raise exception '${broken}'; end if; return new; end $$; create trigger zz_broken before update on public.${table} for each row execute function public.fixture_broken()`);
  const pass = db => scalar(db, 'select public.project_standing_resume_due()');
  const statuses = async ({db, first, other}) => [(await project(db, first.project)).status, (await project(db, other.project)).status];
  const old = await both(was);
  await breaks(old.db, 'work_projects', old.first.project);
  await put(old.db, "update public.work_projects set detail='Project coordination failed' where id=$1", [old.first.project]);
  await assert.rejects(pass(old.db), /This one is broken/);
  assert.deepEqual(await statuses(old), ['blocked', 'blocked']);

  const now = await both();
  for (const [raises, sound] of [[now.first, now.other], [now.other, now.first]]) await apart(now.db, async () => {
    await breaks(now.db, 'work_projects', raises.project);
    const answer = await pass(now.db);
    assert.deepEqual([answer.resumed.map(r => r.projectId), answer.failed, answer.attest, answer.settled], [[sound.project], [{projectId: raises.project, reason}], [], []]);
    assert.deepEqual(await statuses({db: now.db, first: raises, other: sound}), ['blocked', 'running']);
  });

  // The calls whose outcome nobody knows are settled before; there one project may raise as well.
  const {db, first, other} = await both(), calls = {};
  for (const ids of [first, other]) {
    calls[ids.project] = await uuid(db);
    await put(db, "insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,status,created_at) values($1,$2,gen_random_uuid(),'fixture-model',100,'uncertain',now()-interval '2 hours')", [calls[ids.project], ids.developmentJob]);
  }
  await breaks(db, 'mission_calls', calls[first.project]);
  const settled = await pass(db);
  assert.deepEqual([settled.settled, settled.failed, settled.resumed.map(r => r.projectId)], [[calls[other.project]], [{projectId: first.project, reason}], [first.project, other.project]]);
});

const acted = async (db, ids, action, data = {detail: 'The coding run is at work.'}) => {
  const lease = await uuid(db);
  await put(db, "update public.work_projects set status='running',impediment=null,lease=$2,lease_until=now()+interval '1 minute' where id=$1", [ids.project, lease]);
  assert.equal(await scalar(db, 'select public.finish_work_project($1,$2,$3,$4)', [ids.project, lease, action, JSON.stringify(data)]), true);
  return project(db, ids.project);
};
test('waiting for a coding run that is at work is no standstill', async () => {
  const {db, ids} = await planned({run: OVER});
  // Nothing has changed for three hours while the run began so many hours ago.
  const after = (hours, status, more = () => {}) => apart(db, async () => {
    await put(db, 'update public.benchmark_native_spending_approvals set created_at=now()-$2*interval \'1 hour\' where id=$1', [ids.approval, hours]);
    await put(db, 'update public.agent_tasks set status=$2,updated_at=now()-interval \'4 hours\' where id=$1', [ids.developmentJob, status]); await more();
    await acted(db, ids, 'wait');
    await set(db, ids, "progress_since=case when progress_signature is null then null else now()-interval '3 hours' end");
    const p = await acted(db, ids, 'wait'); return [p.status, p.progress_since === null, p.detail];
  });
  const standstill = ['blocked', false, 'No new completed artifact or external execution transition for 02:00:00 in development. Work is blocked; saved results and charges are retained.'];
  for (const [hours, status] of [[3, 'submitted'], [6, 'running'], [7.9, 'submitted']]) assert.deepEqual(await after(hours, status), ['running', true, 'The coding run is at work.'], `${hours} hours`);
  assert.deepEqual(await after(10, 'submitted'), standstill);
  assert.deepEqual(await after(3, 'ready'), standstill, 'the run is over');
  assert.deepEqual(await after(3, 'submitted', () => put(db, 'delete from public.developer_standing_authorizations')), standstill, 'not covered');
});

test('the owner of a covered project reads that it goes on, or that his own word holds it, and the reason stays recorded', async () => {
  const {db, ids} = await planned({run: OVER}), old = 'Blocked at development: ' + UNNAMED;
  // One message holds the state of a project: the last text is the one that he reads.
  const reads = (more, data = {detail: UNNAMED}) => apart(db, async () => { await more?.(); const p = await acted(db, ids, 'block', data); return [p.status, p.detail, p.impediment.impediment, (await texts(db, ids)).at(-1)]; });
  const covered = text => ['blocked', UNNAMED, UNNAMED, text];
  assert.deepEqual(await reads(), covered('The last step came to no usable result. The work goes on by itself after a short pause. Everything that is finished is kept.'));
  assert.deepEqual(await reads(() => put(db, "update public.agent_missions set status='stopped',updated_at=now() where id=$1", [ids.developmentMission])), covered('The work on this project is stopped. Everything that is finished is kept. Say "resume" to go on.'));
  assert.deepEqual(await reads(() => newer(db, ids, {from: ids.project})), covered('A newer finished version of this project exists. This one stays as it is.'));
  const [status, detail, impediment, said] = await reads(() => put(db, 'delete from public.developer_standing_authorizations'));
  assert.deepEqual([status, detail, impediment, said.startsWith(old)], ['blocked', UNNAMED, UNNAMED, true]);
});

test("the owner's resume starts every stopped or paused covered project again, in the plan phase his words belong to the next version", async () => {
  const {db, ids} = await planned({run: OVER});
  const said = (columns, word = 'resume', hash = null) => apart(db, async () => {
    await set(db, ids, `failures=3,lease=gen_random_uuid(),lease_until=now()+interval '1 minute',progress_signature='x',progress_since=now(),${columns}`);
    const answer = await scalar(db, 'select public.control_work_project($1,$2,$3,$4,$5,$6)', [ids.project, ids.actor, ids.chat, word, 'Please go on.', hash]).catch(error => error.message);
    const p = typeof answer === 'string' ? null : await project(db, ids.project);
    return {answer, p, event: p && (await events(db, ids.project, 'resume')).map(e => e.data), texts: p && await texts(db, ids)};
  });
  for (const phase of ['research', 'development', 'delivery', 'browser_check', 'assessment']) for (const status of ['blocked', 'paused']) {
    const {answer, p, event, texts} = await said(`status='${status}',phase='${phase}'`);
    assert.deepEqual([p.status, p.phase, p.failures, p.lease, p.lease_until, p.progress_signature, p.progress_since, p.detail, p.approved_hash, p.active_mission_id], ['running', phase, 0, null, null, null, null, CONTINUES, ids.scope, ids.developmentMission], phase + ' ' + status);
    assert.deepEqual([event, texts, answer.id, answer.status], [[{text: 'Please go on.', previous_status: status}], [CONTINUES], ids.project, 'running']);
  }
  // Not this way: the plan phase, a word with a hash, a project whose time is over, one that is not stopped, one that is not covered.
  const other = async (...args) => { const {p, texts} = await said(...args); assert.ok(!p || !texts.includes(CONTINUES), args[0]); };
  await other("status='blocked',phase='specification'");
  await other("status='blocked'", 'resume', 'f'.repeat(64));
  await other("status='blocked',deadline=now()-interval '1 minute'");
  for (const status of ['running', 'stopped', 'completed', 'awaiting_approval']) await other(`status='${status}'`);
  for (const word of ['note', 'status']) await other("status='blocked'", word);
  await other("status='blocked',organization_version=0,max_missions=16");
});

test('the finding of a deployed check names the step that failed', async () => {
  const {db, ids} = await planned({phase: 'browser_check'});
  await put(db, 'select public.fixture_failed_deployed_check($1)', [ids]);
  const findings = async (failure, value) => apart(db, async () => {
    await put(db, `update public.deployed_acceptance_units set result=result||jsonb_build_object('record',jsonb_build_object('failure',$2::jsonb)) where project_id=$1 and result->'check'->>'passed'='false'`, [ids.project, JSON.stringify(failure)]);
    if (value) await set(db, ids, `spec=jsonb_set(spec,'{finalContract,scenarios,0,steps}',(spec#>'{finalContract,scenarios,0,steps}')||jsonb_build_array(jsonb_build_object('action','expectText','selector','#turn','value','${value}')))`);
    return (await scalar(db, "select public.project_org_independent_failure($1,'deployed_browser')", [ids.project])).findings;
  });
  const text = step => [`The board fits a narrow screen: narrow: ${step}The board is clipped at 390px width`];
  assert.deepEqual(await findings(null), text(''));
  assert.deepEqual(await findings({step: 1, action: 'expectVisible', selector: '#board'}), text('step 1 expectVisible "#board": '));
  assert.deepEqual(await findings({step: 2, action: 'expectText', selector: '#turn'}, 'Your turn'), text('step 2 expectText "#turn", expected "Your turn": '));
  assert.deepEqual(await findings({step: 2, action: 'expectText', selector: '#' + 's'.repeat(300)}, 'v'.repeat(400)), text(`step 2 expectText "#${'s'.repeat(199)}", expected "${'v'.repeat(300)}": `));
});

// The first coding run of a retained state failed in its build, as the owner's route of an ordinary project records it.
async function retainedBuild(db, ids) {
  const source = {approval: ids.approval, grant: await uuid(db)}, next = {approval: await uuid(db), grant: await uuid(db), proposal: '7'.repeat(64)};
  const wip = {kind: 'native-unverified-wip', authorityKind: 'ordinary-developer', verification: 'unverified', taskId: ids.developmentJob, projectId: ids.project, scopeHash: ids.scope, approvedScopeHash: ids.scope,
    checkpointSha: 'e'.repeat(40), grantId: source.grant, approvalId: source.approval, runId: '42'};
  await put(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,developer_proposal_id,consumed_at)
    select $2,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,now()+interval '1 day',project_id,mission_assignment_id,task_id,$3,id,$4,now() from public.benchmark_native_spending_approvals where id=$1`,
  [source.approval, next.approval, JSON.stringify({version: 'ordinary-developer-v1', binding: {scopeHash: ids.scope}, checkpoint: wip}), next.proposal]);
  for (const [digit, side] of [['1', source], ['2', next]]) await put(db, `insert into public.benchmark_execution_grants(id,token_digest,account_id,owner_actor_id,protocol_digest,repository,model,execution_epoch,deadline,project_id,mission_assignment_id,developer_approval_id)
    values($1,repeat($2,64),$3,$4,repeat('a',64),'example/demo-game','fixture-model',$2::integer,now()+interval '1 day',$5,$6,$7)`, [side.grant, digit, ids.account, ids.actor, ids.project, ids.developmentJob, side.approval]);
  await put(db, "insert into public.benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at) values($1,$2,$3,$4,'x','x',$5,$6,now()+interval '1 day')",
    [next.proposal, ids.owner, ids.developmentJob, ids.project, JSON.stringify({version: 'lifecycle-owner-proposal-v1', kind: 'proposal_not_authorization', checkpointSha: wip.checkpointSha}), JSON.stringify(wip)]);
  await put(db, "insert into public.benchmark_lifecycle_decisions(proposal_id,owner_id,decision,developer_approval_id) values($1,$2,'approved',$3)", [next.proposal, ids.owner, next.approval]);
  await put(db, "update public.agent_missions set status='blocked' where id=$1", [ids.developmentMission]);
  await put(db, "update public.mission_assignments set status='failed',lease=null,lease_until=null where id=$1", [ids.developmentJob]);
  await put(db, "update public.agent_tasks set status='blocked',external=$2 where id=$1", [ids.developmentJob, JSON.stringify({developerApprovalId: next.approval, receipt: {outcome: 'BLOCKED', run_id: '43', checks: {build: 'failure'}}})]);
}
test('a covered project does not wait for the recovery of an old build', async () => {
  const {db, ids} = await planned({run: OVER});
  await retainedBuild(db, ids);
  const waits = () => scalar(db, 'select public.project_org_retained_native_build_wait($1)', [ids.project]);
  assert.equal(await waits(), false);
  await put(db, 'delete from public.developer_standing_authorizations');
  assert.equal(await waits(), true);
});

// The mission of the phase under the approval of the coding task, as the lifecycle binds it.
async function bound(db, ids, of) {
  await put(db, "insert into public.benchmark_mission_bindings(mission_id,account_id,baseline_sha,developer_project_id) values($1,$2,repeat('12',20),$3)", [of, ids.account, ids.project]);
  await set(db, ids, `completion_contract='{"version":1}',active_mission_id='${of}'`);
  await put(db, `update public.benchmark_native_spending_approvals a set developer_authority=a.developer_authority||jsonb_build_object('completionContract','{"version":1}'::jsonb,'binding',r.binding) from public.project_runs r where a.task_id=$1 and r.mission_id=$2`, [ids.developmentJob, ids.developmentMission]);
}
const authority = (db, of) => scalar(db, 'select public.developer_current_mission_authority($1)', [of]);
test('the end of a coding window ends neither the review nor the assessment of a covered project, and a coding run needs its own', async () => {
  const {db, ids} = await planned({phase: 'assessment'});
  const lifecycle = await put(db, "select public.fixture_lifecycle_mission($1,'refused',true) l", [ids]).then(r => r.rows[0].l);
  ids.approval = await approval(db, ids); await bound(db, ids, lifecycle.mission);
  const stored = () => scalar(db, 'select to_jsonb(a) from public.benchmark_native_spending_approvals a where a.id=$1', [ids.approval]);
  const answer = (...steps) => apart(db, async () => { for (const step of steps) await step(); return [await authority(db, (await project(db, ids.project)).active_mission_id), await stored()]; });
  const over = () => put(db, "update public.benchmark_native_spending_approvals set deadline=now()-interval '1 hour' where id=$1", [ids.approval]);
  const uncovered = () => put(db, 'delete from public.developer_standing_authorizations');
  const deadline = await scalar(db, "select to_jsonb(deadline) from public.work_projects where id=$1", [ids.project]);
  for (const steps of [[], [uncovered]]) { const [given, own] = await answer(...steps); assert.deepEqual(given, own); }
  { const [given, own] = await answer(over); assert.deepEqual(given, {...own, deadline}); }
  assert.equal((await answer(over, uncovered))[0], null);
  assert.equal((await answer(over, () => set(db, ids, "deadline=now()-interval '1 minute'")))[0], null, 'the project is over');
  assert.equal((await answer(over, () => put(db, 'update public.benchmark_native_spending_approvals set revoked_at=now() where id=$1', [ids.approval])))[0], null);
  // In the development the review after the coding goes on, the coding itself does not.
  const development = status => async () => { await put(db, "update public.agent_missions set project_kind='development' where id=$1", [lifecycle.mission]); await put(db, "update public.mission_assignments set role='development',status=$2 where id=$1", [lifecycle.compose, status]); };
  { const [given, own] = await answer(over, development('completed')); assert.deepEqual(given, {...own, deadline}); }
  for (const status of ['queued', 'waiting_external', 'failed']) assert.equal((await answer(over, development(status)))[0], null, status);
  assert.equal((await answer(over, () => put(db, "update public.agent_missions set project_kind='development' where id=$1", [lifecycle.mission])))[0], null, 'no coding job');
});

test('a pass holds a covered project for the longest time of one step', async () => {
  const {db, ids} = await planned();
  const lease = covered => apart(db, async () => {
    if (!covered) await put(db, 'delete from public.developer_standing_authorizations');
    const claim = await scalar(db, 'select public.claim_work_project()');
    assert.equal(claim.id, ids.project);
    return (Date.parse(claim.lease_until) - Date.parse(claim.updated_at)) / 60000;
  });
  assert.deepEqual([await lease(true), await lease(false)], [5, 2]);
});

// A version of a plan is approved as the service approves it: on the owner's standing authorization, which hands its areas to the Director.
async function approves(db, ids, spec, scope) {
  await put(db, "update public.work_projects set status='awaiting_approval',spec=$2,approval_hash=$3 where id=$1", [ids.project, JSON.stringify(spec), scope]);
  assert.ok(await scalar(db, 'select public.developer_standing_approve_scope($1)', [ids.project]));
}
const packages = async (db, ids) => (await db.query(`select to_jsonb(w) package,(select jsonb_agg(to_jsonb(a) order by a.attempt) from public.project_work_package_attempts a where a.package_id=w.id) attempts,
  (select jsonb_agg(to_jsonb(c) order by c.id) from public.project_worker_contracts c where c.package_id=w.id) orders from public.project_work_packages w where w.project_id=$1 order by w.created_at`, [ids.project])).rows;
// A package of another version of the plan, for the same milestone and the same people.
async function packageOf(db, ids, scope, status) {
  const id = await uuid(db);
  await put(db, `insert into public.project_work_packages select (jsonb_populate_record(w,jsonb_build_object('id',$2::uuid,'scope_hash',$3::text,'status',$4::text,'evidence',null,'findings','["An old finding."]'::jsonb,'created_at',w.created_at-interval '1 day'))).*
    from public.project_work_packages w where w.id=$1`, [ids.package, id, scope, status]);
  return id;
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const smart = (role, paths = []) => ({objective: 'Package ' + role, deliverable: 'The package ' + role, instruction: 'Do the package ' + role + '.', parentObjective: 'Build a small browser game that fits a narrow screen.',
  capability: role, acceptance: [{criterion: 'The approved scope is complete', evidence: 'The saved result'}], inventory: [{item: 'The approved scope', contextChars: 4000}],
  estimate: {basis: 'declared_inventory', tokens: 90000, seconds: 900, rationale: 'One attempt.', uncertainty: 'Low.'}, paths, tokens: 250000, deadline: later(6), maxAssignments: 1});
const order = ids => ({action: 'commission_package', workerId: ids.developer, writerId: ids.developer, reviewerId: ids.reviewer, milestoneIndex: 0, objective: 'Implement the approved game',
  deliverables: ['The approved game'], interfaces: ['The existing application'], acceptance: ['Moves alternate'], dependencies: [], paths: ['app/demo/'], tokens: 900000, ceilingMicrousd: 9000000,
  deadline: later(8), maxAttempts: 2, tasks: {development: smart('development', ['app/demo/page.tsx']), compose: smart('compose'), review: smart('review')}});
const grant = (ids, node = ids.developer) => ({action: 'grant_scope', nodeId: node, paths: ['app/demo/']});
const READY = {action: 'ready'};
// One step of the project worker: the scheduler leaves the project to it, and it records what it has.
async function workerStep(db, ids, action, data) {
  const claim = await scalar(db, 'select public.claim_work_project()');
  assert.equal(claim.id, ids.project);
  assert.equal(await scalar(db, 'select public.project_org_schedule($1,$2)', [claim.id, claim.lease]), null, action);
  assert.equal(await scalar(db, 'select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, action, JSON.stringify(data)]), true, action);
  return project(db, ids.project);
}
test('the next version of a plan is built, accepted and closed with a package of its own, the first one stays as it is', async () => {
  for (const left of ['accepted', 'queued']) {
    // The first version ended in its assessment, or in the coding while its package waited for the next attempt.
    const {db, ids} = await planned({phase: left === 'accepted' ? 'assessment' : 'development', run: OVER}), {spec} = await project(db, ids.project), scope = 'f'.repeat(64), head = 'cd'.repeat(20);
    const built = await scalar(db, `select jsonb_build_object('task',to_jsonb(t),'result',coalesce(j.result,'{}'),'evidence',w.evidence) from public.mission_assignments j join public.agent_tasks t on t.id=j.id, public.project_work_packages w where j.id=$1 and w.id=$2`, [ids.developmentJob, ids.package]);
    await put(db, 'update public.project_work_packages set status=$2 where id=$1', [ids.package, left]);
    if (left === 'queued') await set(db, ids, 'active_mission_id=null');
    const [first] = await packages(db, ids), base = left === 'accepted' ? ids.head : '12'.repeat(20);
    assert.equal(await scalar(db, "select public.project_org_return_plan($1,'fixture','[\"The board is too wide.\"]')", [ids.project]), true);
    await approves(db, ids, spec, scope);
    const asked = async () => { const {schedule} = await tick(db); assert.equal(schedule?.nodeId, ids.root, JSON.stringify(schedule)); };
    const needed = () => scalar(db, 'select decision_needed from public.project_organization_nodes where id=$1', [ids.root]);

    // Nobody is asked, and the package of this version is still missing: that is what the Director is asked for, whatever is left of the version before.
    await apart(db, async () => { await put(db, 'update public.project_organization_nodes set decision_needed=false where project_id=$1', [ids.project]); await asked(); assert.equal((await events(db, ids.project, 'package_decision_requested')).length, 1); });
    await asked();
    await apart(db, async () => { await packageOf(db, ids, scope, 'queued'); await decide(db, [grant(ids)]); assert.equal(await needed(), false, 'the package of this version is there'); });
    await decide(db, [grant(ids)]);
    assert.equal(await needed(), true, 'the package of this version is still to be ordered');
    await asked(); await decide(db, [order(ids), READY]);
    assert.equal(await needed(), false);
    const second = async () => { const all = await packages(db, ids); assert.equal(all.length, 2); assert.deepEqual(all[0], first); return all[1]; };
    let own = await second(), p = await workerStep(db, ids, 'child', {kind: 'development', objective: 'Implement the approved game.', evidence: {}});
    assert.deepEqual([own.package.scope_hash, own.package.milestone_index, own.package.status, own.attempts, own.orders.length, p.cycles], [scope, 0, 'queued', null, 3, 1]);
    own = await second();
    assert.deepEqual([own.package.status, own.attempts.map(a => [a.attempt, a.mission_id, a.base_sha])], ['running', [[1, p.active_mission_id, base]]]);

    // The coding run ends with a verified commit, as the mission worker records it.
    const {contractHash} = (await runOf(db, p.active_mission_id)).binding, scenarios = spec.finalContract.scenarios.map(s => ({name: s.name, passed: true})), pullRequest = 'https://github.com/example/demo-game/pull/10';
    const acceptance = {passed: true, projectId: ids.project, headSha: head, contractHash, checks: scenarios};
    const native = {version: 1, outcome: 'READY', repository: 'example/demo-game', issue_number: 9, run_id: 4343, pr_url: pullRequest, tested_head_sha: head, reviewed_head_sha: head, projectAcceptance: acceptance,
      checks: {build: 'success', repair: 'skipped', test: 'true', review: 'pass', retest: 'skipped', final_review: 'skipped'}};
    const result = {verification: {testedHeadSha: head, observedHeadSha: head, reviewedHeadSha: head, projectAcceptance: acceptance, pullRequest, draft: true,
      packageDelta: {baseSha: base, headSha: head, changedFiles: [{path: 'app/demo/page.tsx'}]}}, external: {receipt: native}};
    const coding = await scalar(db, "select id from public.mission_assignments where mission_id=$1 and role='development'", [p.active_mission_id]);
    await put(db, `insert into public.agent_tasks select (jsonb_populate_record(t,jsonb_build_object('id',$2::uuid,'chat_id',$2::uuid,'request_id','second','status','ready','initial_input','Implement it.','external',$3::jsonb))).* from public.agent_tasks t where t.id=$1`,
      [ids.developmentJob, coding, JSON.stringify({receipt: native, issueNumber: 9, prUrl: pullRequest})]);
    await put(db, `update public.mission_assignments set status='completed',result=$2,payload=payload||'{"development_input":"Implement it."}' where id=$1`, [coding, JSON.stringify(result)]);
    await put(db, "update public.agent_missions set status='completed',result='Built.' where id=$1", [p.active_mission_id]);
    await asked();
    await decide(db, [{action: 'evaluate_package', packageId: own.package.id, assignmentId: coding, accepted: true, checks: [{criterion: 'Moves alternate', passed: true, assignmentId: coding, evaluation: 'Observed on the preview.'}]}]);
    own = await second();
    assert.deepEqual([own.package.status, own.package.evidence.head], ['accepted', head]);

    // From here on nobody has to be asked: the accepted package of this version covers the whole product.
    p = await workerStep(db, ids, 'advance', {head, taskId: coding});
    assert.deepEqual([p.phase, p.milestone_index, p.verified_sha], ['delivery', 1, head]);
    const preview = {immutable: true, headSha: head, deploymentId: 'fixture', statusId: 7, url: 'https://preview.example.com'};
    p = await workerStep(db, ids, 'preview', preview);
    p = await workerStep(db, ids, 'browser', {...preview, passed: true, projectId: ids.project, contractHash, checks: scenarios});
    p = await workerStep(db, ids, 'child', {kind: 'assessment', objective: 'Assess the delivered game.', evidence: {}});
    const review = p.active_mission_id, checked = ['requirement:assigned-outcome', 'criterion:1', 'criterion:2', 'overall-objective', 'factual-support', 'prior-findings'].map(id => ({id, passed: true, evidence: 'Seen on the preview.'}));
    await put(db, "update public.mission_assignments set status='completed',result='{}' where mission_id=$1", [review]);
    const account = await scalar(db, 'select account_id from public.benchmark_mission_bindings where mission_id=$1', [review]);
    for (const [key, agent, needs, answer] of [['compose', ids.agents.developer, [], {text: 'The game is complete.'}], ['review', ids.agents.reviewer, ['compose'], {verdict: 'pass', checks: checked}]]) {
      const id = await uuid(db), call = await uuid(db);
      await put(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,result,detail) values($1,$2,$3,$3,$4,'Do it.',$5,'completed',1,$6,'Done')`,
        [id, review, key, agent, needs, JSON.stringify({...answer, model: 'fixture-model'})]);
      await put(db, "insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,status,actual_tokens) values($1,$2,gen_random_uuid(),'openai:fixture-model',100,'completed',90)", [call, id]);
      await put(db, `insert into public.benchmark_budget_calls(account_id,request_key,model,reserved_tokens,state,actual_tokens,legacy_mission_call_id,provider_namespace,provider_request_id,provider_usage,pricing_snapshot,provider_receipt_at)
        values($1,$2::text,'openai:fixture-model',100,'settled',90,$2::uuid,'openai-responses',$2::text,'{}','{}',now())`, [account, call]);
    }
    await put(db, "update public.agent_missions set status='completed',result='The game is complete.' where id=$1", [review]);
    p = await workerStep(db, ids, 'complete', {receipt: {}});
    assert.equal(p.status, 'completed', p.detail);
    const [accepted] = await events(db, ids.project, 'single_package_project_accepted');
    assert.deepEqual([accepted.data.packageId, accepted.data.head, accepted.data.approvedScopeHash], [own.package.id, head, scope]);
    await second();
  }
});

const EARLIER_VERSION = '0'.repeat(64), STATES = ['queued', 'running', 'review', 'rejected', 'repair', 'accepted'];
test('a package of an earlier version counts nowhere for the present one', async () => {
  // Nobody has to be asked about a product that the one accepted package of its plan covers, whatever an earlier version left.
  for (const covered of [true, false]) {
    const {db, ids} = await planned({phase: 'assessment', covered}), evidence = () => scalar(db, 'select public.project_org_direct_package_evidence($1)', [ids.project]);
    const before = await evidence();
    assert.equal(before.packageId, ids.package);
    for (const status of STATES) await apart(db, async () => {
      await packageOf(db, ids, EARLIER_VERSION, status);
      await put(db, 'update public.project_work_packages set max_attempts=max_attempts where id=$1', [ids.package]); // so that a search meets the earlier one first
      assert.deepEqual(await evidence(), before, status);
    });
    // The present version needs an accepted package of its own, and only one.
    await apart(db, async () => { await put(db, "update public.project_work_packages set scope_hash=$2 where id=$1", [ids.package, EARLIER_VERSION]); assert.equal(await evidence(), null); });
    await apart(db, async () => { await put(db, "update public.project_work_packages set milestone_index=1 where id=$1", [await packageOf(db, ids, EARLIER_VERSION, 'accepted')]);
      await put(db, 'update public.project_work_packages set scope_hash=$2 where project_id=$1', [ids.project, ids.scope]); assert.equal(await evidence(), null); });
  }
  // The manager and the Director certify what is finished, although a package of the earlier version was never accepted.
  for (const earlier of [true, false]) {
    const {db, ids} = await planned({phase: 'assessment', shape: 'hierarchy'});
    if (earlier) { await packageOf(db, ids, EARLIER_VERSION, 'rejected'); await acceptOrganization(db, ids); }
    else { await put(db, "update public.project_work_packages set status='rejected' where id=$1", [ids.package]); await assert.rejects(acceptOrganization(db, ids), /Unaccepted work packages prevent component certification/); }
    assert.deepEqual((await db.query('select distinct status from public.project_organization_nodes where id=any($1::uuid[])', [[ids.manager, ids.developer, ids.reviewer]])).rows.map(r => r.status), [earlier ? 'accepted' : 'active']);
  }
  // A lead whose own orders failed twice is asked again after a pause, unless a package of the present version waits for its word.
  const {db, ids} = await planned({shape: 'hierarchy'}), rests = () => scalar(db, 'select public.project_org_management_resting($1,$2,null)', [ids.project, ids.manager]);
  for (let i = 0; i < 2; i++) {
    const failed = await uuid(db);
    await put(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,updated_at) select $1,'Measure it.',team,'blocked',60000,deadline,$2,'organization_work','{}',now() from public.agent_missions where id=$3`, [failed, ids.project, ids.plan]);
    await put(db, "insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,mission_id,status) values($1,$2,gen_random_uuid(),'analysis','Measure it.',$3,'blocked')", [ids.project, ids.developer, failed]);
  }
  assert.equal(await rests(), true);
  for (const status of STATES) await apart(db, async () => { await packageOf(db, ids, EARLIER_VERSION, status); assert.equal(await rests(), true, status); });
  for (const status of STATES) await apart(db, async () => { await put(db, 'update public.project_work_packages set status=$2 where id=$1', [ids.package, status]); assert.equal(await rests(), !['review', 'rejected'].includes(status), status); });
});

// What a call answers, and every record that it adds, changes or removes. New ids and times differ from run to run, and the
// records have no order.
const TOKEN = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d(?::\d\d)?)|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}|[0-9a-f]{32}/g;
async function effect(db, stored, known, work) {
  const clock = Date.parse(await scalar(db, 'select to_jsonb(now())'));
  const told = value => {
    const times = [];
    return {text: (JSON.stringify(value) ?? 'nothing').replace(TOKEN, t => { if (known.has(t)) return t; if (!/^\d{4}-\d\d-/.test(t)) return '<id>'; times.push(Date.parse(t)); return '<time>'; }), times};
  };
  await db.query('savepoint call_');
  const answer = told(await work().catch(async error => { await db.query('rollback to savepoint call_'); return error.message; }));
  const now = Object.entries(await records(db)).flatMap(([table, rows]) => rows.map(row => JSON.stringify([table, row]))), left = new Set(now);
  const added = now.filter(row => !stored.has(row)).map(row => told(JSON.parse(row)))
    .sort((a, b) => a.text < b.text ? -1 : a.text > b.text ? 1 : a.times.map((time, i) => time - b.times[i]).find(Boolean) ?? 0);
  return {answer: answer.text, added: added.map(row => row.text), removed: [...stored].filter(row => !left.has(row)).sort(), times: [answer, ...added].flatMap(row => row.times).map(at => [at, clock])};
}
const NAMED = [UNNAMED, UNIT, STANDSTILL, 'GitHub is not reachable.', 'Project coordination failed', 'Worker window unavailable within its bounded authority: the reviewer', 'Final verified task binding is missing; the task has to be bound again.',
  'Project management made no change to the development work; the next decision waits for a change or the recovery interval.', 'Final package repair unavailable within its bounded authority: no bounded repair remains. Saved work, findings and usage records are retained.'];
const same = (db, ids) => put(db, `update public.project_events e set data=e.data||jsonb_build_object('managementState',public.project_org_management_state(p.id,public.project_org_lifecycle_mission(p.id)))
  from public.work_projects p where p.id=$1 and e.project_id=p.id and e.event='block'`, [ids.project]);
const passes = db => scalar(db, "select public.project_standing_resume_due()-'failed'");
const CALLS = {
  development: [
    ['the next pass', db => scalar(db, 'select public.claim_work_project()')], ['a tick', db => tick(db)], ['the pass of all', async (db, ids) => { await stopped(db, ids); return passes(db); }],
    ...NAMED.flatMap(detail => [[detail, async (db, ids) => { await stopped(db, ids, detail, {rounds: 9}); return resume(db, ids.project); }], [detail + ' and nothing changed', async (db, ids) => { await stopped(db, ids, detail, {rounds: 9}); await same(db, ids); return resume(db, ids.project); }]]),
    ['a usage stop', async (db, ids) => { const detail = 'Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.'; await stopped(db, ids, detail); await happened(db, ids, 'usage_stop', {previousStatus: 'running'}, 180); return resume(db, ids.project); }],
    ['a finished newer version', async (db, ids) => { await stopped(db, ids, STANDSTILL); await newer(db, ids, {from: ids.project}); return resume(db, ids.project); }],
    ['a mission that he stopped', async (db, ids) => { await scalar(db, "select public.control_mission($1,'stop')", [ids.developmentMission]); await stopped(db, ids, STANDSTILL); return resume(db, ids.project); }],
    ['waiting', async (db, ids) => { await acted(db, ids, 'wait'); await set(db, ids, "progress_since=now()-interval '3 hours'"); return (await acted(db, ids, 'wait')).detail; }],
    ['a stop', async (db, ids) => (await acted(db, ids, 'block', {detail: UNNAMED})).impediment], ['an error', async (db, ids) => (await acted(db, ids, 'error', {detail: UNNAMED})).impediment],
    ['the recovery of an old build', async (db, ids) => { await retainedBuild(db, ids); return [await scalar(db, 'select public.project_org_retained_native_build_wait($1)', [ids.project]), await tick(db)]; }],
    ['a coding window', async (db, ids) => { await bound(db, ids, ids.developmentMission); return authority(db, ids.developmentMission); }],
    ['a coding window that is over', async (db, ids) => { await bound(db, ids, ids.developmentMission); await put(db, "update public.benchmark_native_spending_approvals set deadline=now()-interval '1 hour'"); await put(db, "update public.mission_assignments set status='completed' where id=$1", [ids.developmentJob]); return authority(db, ids.developmentMission); }],
    ['the order of a package', async (db, ids) => {
      await put(db, 'delete from public.project_work_package_attempts'); await put(db, 'delete from public.project_worker_admissions'); await put(db, 'delete from public.project_worker_contracts'); await put(db, 'delete from public.project_work_packages');
      await set(db, ids, 'active_mission_id=null,cycles=0'); await put(db, "insert into public.project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,array['app/demo/'])", [ids.root, ids.scope]);
      await put(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
      const asked = await tick(db), needed = () => scalar(db, 'select decision_needed from public.project_organization_nodes where id=$1', [ids.root]);
      await decide(db, [grant(ids)]); const between = await needed(), again = await tick(db); await decide(db, [order(ids), READY]); return [asked, between, again, await needed(), await tick(db)];
    }],
    ['what a lead waits for', async (db, ids) => { await set(db, ids, 'active_mission_id=null'); await put(db, "update public.project_work_packages set status='review' where id=$1", [ids.package]); return scalar(db, 'select public.project_org_management_resting($1,$2,null)', [ids.project, ids.root]); }],
    ...['stop', 'pause', 'note', 'status'].map(word => ['his ' + word, (db, ids) => says(db, ids, word)]), ['his stop of a finished product', async (db, ids) => { await set(db, ids, "status='completed'"); return says(db, ids, 'stop'); }],
    ...['blocked', 'paused'].map(status => [`his resume of a ${status} project`, async (db, ids) => { await set(db, ids, `status='${status}'`); return says(db, ids, 'resume'); }]),
    ['his resume in the plan phase', async (db, ids) => { await set(db, ids, "status='blocked',phase='specification',approved_hash=null,approval_hash=null,active_mission_id=null"); return says(db, ids, 'resume'); }],
    ['his resume with a hash', async (db, ids) => { await set(db, ids, "status='blocked'"); return says(db, ids, 'resume', ids.scope); }],
  ],
  assessment: [
    ['a tick', db => tick(db)], ['the evidence of its package', (db, ids) => scalar(db, 'select public.project_org_direct_package_evidence($1)', [ids.project])],
    ...['running', 'blocked'].flatMap(status => [
      [`a failed check of a ${status} project`, async (db, ids) => { await put(db, 'select public.fixture_failed_deployed_check($1)', [ids]); await put(db, `update public.deployed_acceptance_units set result=result||'{"record":{"failure":{"step":1,"action":"expectVisible","selector":"#board"}}}' where result->'check'->>'passed'='false'`);
        await set(db, ids, `status='${status}',phase='browser_check'`); return [await scalar(db, "select public.project_org_independent_failure($1,'deployed_browser')", [ids.project]), await tick(db)]; }],
      [`a refused product of a ${status} project`, async (db, ids) => { await put(db, 'select public.fixture_failed_final_assessment($1)', [ids]); await set(db, ids, `status='${status}'`); return [await scalar(db, "select public.project_org_independent_failure($1,'assessment_review')", [ids.project]), await tick(db)]; }]]),
    ['an assessment without a result', async (db, ids) => { await put(db, "select public.fixture_lifecycle_mission($1,'refused',true)", [ids]); await put(db, "update public.agent_missions set status='blocked' where project_kind='assessment'"); await stopped(db, ids, UNIT, {rounds: 9}); return resume(db, ids.project); }],
    ['a coding window that is over', async (db, ids) => { const {mission} = await put(db, "select public.fixture_lifecycle_mission($1,'refused',true) l", [ids]).then(r => r.rows[0].l); await approval(db, ids); await bound(db, ids, mission);
      const live = await authority(db, mission); await put(db, "update public.benchmark_native_spending_approvals set deadline=now()-interval '1 hour'"); return [live, await authority(db, mission)]; }],
    ['his resume', async (db, ids) => { await set(db, ids, "status='blocked'"); return says(db, ids, 'resume'); }],
  ],
};
// Four kinds of projects that are not covered: one without an authorization, and three that have one.
const NOT_COVERED = {not: {'no authorization': () => {}}, covered: {
  'an earlier organization': (db, ids) => set(db, ids, 'organization_version=0,max_missions=16'),
  'a provider trial': (db, ids) => put(db, "insert into public.project_provider_execution(project_id,owner_id,objective_hash,deadline,approved_scope) select id,$2,encode(sha256(convert_to(objective||clarifications,'UTF8')),'hex'),deadline,approved_hash from public.work_projects where id=$1", [ids.project, ids.owner]),
  'a benchmark': async (db, ids) => { const model = (await scalar(db, "select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.benchmark_full_project_bindings'::regclass and pg_get_constraintdef(oid) like '%model%'")).match(/'([^']+)'/)[1];
    await put(db, "insert into public.benchmark_full_project_bindings(project_id,trial_id,account_id,benchmark_contract_hash,baseline_sha,model) values($1,gen_random_uuid(),$2,repeat('a',64),repeat('12',20),$3)", [ids.project, ids.account, model]); },
}};
test('a project that is not covered gets every answer and leaves every record as before', async () => {
  const {db, name} = await copy(was), cases = [];
  for (const phase of Object.keys(CALLS)) for (const covered of [true, false]) {
    const {ids} = await planned({inside: db, phase, covered, run: OVER});
    for (const [kind, make] of Object.entries(NOT_COVERED[covered ? 'covered' : 'not'])) for (const [what, call] of CALLS[phase]) cases.push({title: `${kind}, ${phase}: ${what}`, ids, make, call});
  }
  const stored = new Set(Object.entries(await records(db)).flatMap(([table, rows]) => rows.map(row => JSON.stringify([table, row])))), known = new Set(JSON.stringify([...stored]).match(TOKEN)), runs = [];
  for (const migrated of [false, true]) {
    const {db: own} = await copy(name), effects = [];
    if (migrated) { await own.query(sql); await own.query(releases); }
    for (const {title, ids, make, call} of cases) effects.push(await apart(own, async () => {
      await put(own, "update public.work_projects set status='paused' where id<>$1", [ids.project]);
      await make(own, ids);
      assert.equal(await scalar(own, 'select public.project_usage_metered($1)', [ids.project]), false, title);
      return effect(own, stored, known, () => call(own, ids));
    }));
    runs.push(effects);
  }
  for (const [i, {title}] of cases.entries()) {
    const [{times: earlier, ...before}, {times, ...after}] = runs.map(r => r[i]);
    assert.deepEqual(after, before, title);
    for (const [j, [at, clock]] of times.entries()) assert.ok(at === earlier[j][0] || Math.abs(at - clock - earlier[j][0] + earlier[j][1]) < 30000, `${title}: time ${j}`);
  }
});
