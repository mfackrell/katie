import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startCluster, installFixture, applyMigration, migrations, one, scalar, id, hex, functionAccess, installedCode, asRole,
  seedProject, seedNativeMission, offerProposal, lease} from './helpers/controller-hygiene-postgres.mjs';
import {definition, dispatchRecovery, newestFile, source} from './helpers/migration-source.mjs';

// A coding run that ended is continued, or gets a new plan, by the delivery upkeep. Until that step is made the project
// waits for it, for a bounded time (project_delivery_step_owed); then the manager of the package decides. The window of
// a new plan may be shorter than the one of an approval that can authorize nothing any more, a plan revives the package
// of its run as long as no manager decided about it, and a coding task that cannot be prepared is prepared again or
// decided by its manager instead of ending the project. The patched functions are loaded exactly as the migrations
// define them. Synthetic rows only; no real identifiers.
const FILE = '20261222100200_delivery_next_step.sql';
const PATCHED = ['project_waiting_on_owner(uuid)', 'developer_lifecycle_decide(uuid,uuid,text,text,text)', 'recover_project_development_dispatch(uuid)',
  'developer_delivery_terms(jsonb,jsonb,jsonb)', 'developer_lifecycle_continue(uuid,text,jsonb)'];
const OWED = 'project_delivery_step_owed(uuid)', REVIVE = 'project_org_revive_reviewed_package(uuid)';
const MINUTE = 60, HOUR = 3600;

// What the patched functions read besides the shared fixture's tables, and the standing authorization of an owner.
async function predecessors(db) {
  await db.query(`create table managed_agents(id uuid,config jsonb,version integer,archived boolean);
    create table fixture_standing(owner_id uuid,project_id uuid);
    create function developer_standing_authorization(p_owner uuid,p_project uuid) returns uuid language sql stable as
     $$select owner_id from fixture_standing where owner_id=p_owner and project_id=p_project limit 1$$;
    create function project_standing_authorization(p_project uuid) returns uuid language sql stable as
     $$select owner_id from fixture_standing where project_id=p_project limit 1$$;`);
  for (const name of ['developer_lifecycle_decide', 'developer_lifecycle_continue', 'developer_delivery_terms']) await db.query(definition(source(newestFile(name)), name));
  await db.query(dispatchRecovery());
}

let cluster, db;
before(async () => {
  cluster = await startCluster('delivery-next-step-');
  const admin = await cluster.connect();
  for (const name of ['hold', 'decide', 'drifted', 'terms']) await admin.query('create database ' + name);
  db = await cluster.connect('hold');
  await installFixture(db);
  await applyMigration(db, migrations.supersession);
  await applyMigration(db, migrations.stallClock);
  await predecessors(db);
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

const waiting = project => scalar(db, 'select project_waiting_on_owner($1)', [project]);
const owed = project => scalar(db, 'select project_delivery_step_owed($1)', [project]);
const ago = (table, column, where, seconds) => db.query(`update ${table} set ${column}=now()-make_interval(secs=>$2) where id=$1`, [where, seconds]);
const note = (p, data, secondsAgo = 0, event = 'lifecycle_proposal_impediment') => db.query(
  'insert into project_events(project_id,event,data,created_at) values($1,$2,$3,now()-make_interval(secs=>$4))', [p.project, event, {taskId: p.task, ...data}, secondsAgo]);
const only = ids => db.query("update work_projects set status=case when id=any($1::uuid[]) then 'running' else 'paused' end,lease=null,lease_until=null where status in ('running','paused')", [ids]);
const claimed = async () => (await scalar(db, 'select claim_work_project()'))?.id ?? null;
const finish = async (project, detail = 'Delegated work is progressing.') => asRole(db, 'service_role', async () => scalar(db, "select finish_work_project($1,$2,'wait',$3)", [project, await held(project), {detail}]));
const held = async project => { await db.query('reset role'); const value = await lease(db, project); await db.query('set role service_role'); return value; };
const schedule = async project => { const value = await lease(db, project); return scalar(db, 'select project_org_schedule($1,$2)', [project, value]); };
const packageOf = p => scalar(db, 'select status from project_work_packages where id=$1', [p.package]);

// A covered project whose package's coding run ended: nothing was continued, proposed or decided yet.
async function stopped({covered = true, age = 0, packageStatus = 'running', ...options} = {}) {
  const p = await seedProject(db), run = await seedNativeMission(db, p, options), pack = id();
  await db.query('insert into project_work_packages(id,project_id,manager_id,worker_id,status) values($1,$2,$3,$4,$5)', [pack, p.project, p.director, p.worker, packageStatus]);
  await db.query('insert into project_work_package_attempts(package_id,attempt,mission_id) values($1,1,$2)', [pack, run.mission]);
  await ago('agent_tasks', 'updated_at', run.task, age);
  if (covered) await db.query('insert into fixture_standing values($1,$2)', [p.owner, p.project]);
  return {...p, ...run, package: pack};
}

test('without the wait the first pass after a run ended hands the package to its manager', async () => {
  const p = await stopped();
  await only([p.project]);
  assert.equal(await claimed(), p.project);
  assert.ok((await schedule(p.project)).missionId, 'a management session was started');
  assert.equal(await packageOf(p), 'review', 'and no plan can continue the run any more');
});

test('one migration adds two functions, patches five functions once and keeps their rights', async () => {
  const sql = source(FILE);
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.deepEqual(sql.match(/^\s*grant\s.*$/gim), [`grant execute on function public.${OWED} to service_role;`]);
  assert.doesNotMatch(sql, /^\s*(insert into|update \w+ set|delete from|alter|drop|truncate|create table)\b.*;\s*$/im, 'no data and no other object changes outside the functions');
  const access = {};
  for (const name of PATCHED) access[name] = await functionAccess(db, name);
  const code = await installedCode(db);
  await applyMigration(db, FILE);
  for (const name of PATCHED) assert.deepEqual(await functionAccess(db, name), access[name], name + ' keeps its rights, configuration and access');
  assert.deepEqual(await one(db, `select has_function_privilege('service_role',$1,'execute') service,has_function_privilege('anon',$1,'execute') anon,
    has_function_privilege('authenticated',$1,'execute') authenticated,(select prosecdef from pg_proc where oid=$1::regprocedure) definer,
    (select provolatile::text from pg_proc where oid=$1::regprocedure) volatile,(select proconfig from pg_proc where oid=$1::regprocedure) config`, [OWED]),
  {service: true, anon: false, authenticated: false, definer: true, volatile: 's', config: ['search_path=public, pg_temp']});
  assert.deepEqual(await one(db, `select has_function_privilege('anon',$1,'execute') anon,has_function_privilege('authenticated',$1,'execute') authenticated,
    (select prosecdef from pg_proc where oid=$1::regprocedure) definer,(select proconfig from pg_proc where oid=$1::regprocedure) config`, [REVIVE]),
  {anon: false, authenticated: false, definer: true, config: ['search_path=public, pg_temp']});
  const installed = await installedCode(db);
  const changed = installed.functions.filter(f => !code.functions.some(g => g.signature === f.signature && g.definition === f.definition)).map(f => f.signature).sort();
  assert.deepEqual(changed, [OWED, REVIVE, ...PATCHED].sort());
  assert.deepEqual(installed.triggers, code.triggers);
  await applyMigration(db, FILE);
  assert.deepEqual(await installedCode(db), installed, 'applying the migration again changes nothing');
});

test('an unknown predecessor refuses the whole migration and leaves nothing behind', async () => {
  const drifted = await cluster.connect('drifted');
  await installFixture(drifted);
  await applyMigration(drifted, migrations.supersession);
  await applyMigration(drifted, migrations.stallClock);
  await predecessors(drifted);
  for (const [name, find, put] of [
    ['project_waiting_on_owner(uuid)', ' select exists(\n  select 1\n  from work_projects p', ' select exists(\n  select 2\n  from work_projects p'],
    ['project_waiting_on_owner(uuid)', '  where p.id=p_project\n', '  where p_project=p.id\n'],
    ['developer_lifecycle_decide(uuid,uuid,text,text,text)', 'deadline<a.deadline then', 'a.deadline>deadline then'],
    ['recover_project_development_dispatch(uuid)', "UPDATE agent_missions SET status='blocked',detail=reason", "UPDATE agent_missions SET detail=reason,status='blocked'"],
    ['recover_project_development_dispatch(uuid)', "ELSIF coalesce(length(j.payload->>'development_input'),0)=0 OR", "ELSIF coalesce(length(j.payload->>'development_input'),0)<1 OR"],
    ['developer_delivery_terms(jsonb,jsonb,jsonb)', "org#>>'{package,status}'<>'running'", "org#>>'{package,status}' is distinct from 'running'"],
    ['developer_lifecycle_continue(uuid,text,jsonb)', "where id=j.mission_id and status in ('running','blocked');", "where id=j.mission_id and status in ('blocked','running');"],
    ['developer_lifecycle_decide(uuid,uuid,text,text,text)', " update agent_missions set status='running',updated_at=now() where id=mission;", " update agent_missions set updated_at=now(),status='running' where id=mission;"],
  ]) {
    const genuine = await scalar(drifted, 'select pg_get_functiondef($1::regprocedure)', [name]);
    assert.equal(genuine.split(find).length, 2, name);
    await drifted.query(genuine.replace(find, () => put));
    const untouched = await installedCode(drifted);
    await assert.rejects(applyMigration(drifted, FILE), new RegExp('Unexpected predecessor of ' + name.split('(')[0]));
    await drifted.query('rollback');
    assert.deepEqual(await installedCode(drifted), untouched, name + ': nothing changed');
    await drifted.query(genuine);
  }
});

test('a covered project waits for the next step of a coding run that ended, and nothing else waits', async () => {
  assert.equal(await owed((await stopped()).project), true);
  for (const [what, options, change] of [
    ['a project without the standing authorization', {covered: false}],
    ['a task that is dispatched', {taskStatus: 'dispatching'}],
    ['a task that runs', {taskStatus: 'submitted'}],
    ['a task that is done', {taskStatus: 'ready'}],
    ['a package that waits for its manager', {packageStatus: 'review'}],
    ['a package that is repaired', {packageStatus: 'repair'}],
    ['a package that was rejected', {packageStatus: 'rejected'}],
    ['a coding task without a package', {}, p => db.query('delete from project_work_package_attempts where package_id=$1', [p.package])],
    ['a revoked approval', {}, p => db.query('update benchmark_native_spending_approvals set revoked_at=now() where id=$1', [p.approval])],
    ['a task without an approval', {}, p => db.query('delete from benchmark_native_spending_approvals where id=$1', [p.approval])],
    ['an approval of a trial', {}, p => db.query('update benchmark_native_spending_approvals set trial_id=gen_random_uuid(),developer_authority=null where id=$1', [p.approval])],
    ['another phase', {}, p => db.query("update work_projects set phase='assessment' where id=$1", [p.project])],
    ['a project without an organization', {}, p => db.query('update work_projects set organization_version=0 where id=$1', [p.project])],
    ['another active mission', {}, p => db.query('update work_projects set active_mission_id=null where id=$1', [p.project])],
    ['another kind of mission', {}, p => db.query("update agent_missions set project_kind='assessment' where id=$1", [p.mission])],
    ['another role', {}, p => db.query("update mission_assignments set role='compose' where id=$1", [p.task])],
    ['another kind of task', {}, p => db.query("update agent_tasks set kind='review' where id=$1", [p.task])],
  ]) {
    const p = await stopped(options);
    await change?.(p);
    assert.equal(await owed(p.project), false, what);
    assert.equal(await waiting(p.project), false, what);
  }
  assert.equal(await owed(id()), false);
  assert.equal(await owed(null), false);
  // Only the newest approval counts: a former one that was revoked does not end the wait.
  const p = await stopped();
  await db.query(`insert into benchmark_native_spending_approvals(id,task_id,project_id,account_id,owner_id,actor_id,chat_id,mission_assignment_id,revoked_at,deadline,developer_authority,created_at)
    select gen_random_uuid(),task_id,project_id,account_id,owner_id,actor_id,chat_id,mission_assignment_id,now(),deadline,developer_authority,created_at-interval '1 hour'
    from benchmark_native_spending_approvals where id=$1`, [p.approval]);
  assert.equal(await owed(p.project), true);
  // An open question to the owner still is a wait of its own, in a project that is not covered and in one without an
  // organization.
  for (const covered of [false, true]) {
    const asked = await stopped({covered});
    if (covered) await db.query('update work_projects set organization_version=0 where id=$1', [asked.project]);
    await offerProposal(db, asked, asked.task);
    assert.deepEqual([await owed(asked.project), await waiting(asked.project)], [false, true]);
  }
});

test('an offer that was left undecided does not keep a covered project from its manager', async () => {
  // Every stop saves an offer for a week. It stays undecided when the upkeep continued the run under its plan instead.
  for (const [ending, end] of [
    ['a recorded hand-over', p => note(p, {reason: 'plan_input_invalid', handOver: true})],
    ['eight hours of failures', async p => { await note(p, {reason: 'proposal_failed', retryAfterSeconds: 900}, 9 * HOUR); await note(p, {reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, HOUR); }],
    ['two silent hours', p => ago('agent_tasks', 'updated_at', p.task, 3 * HOUR)],
  ]) {
    const p = await stopped({ageSeconds: 40 * HOUR});
    await offerProposal(db, p, p.task);
    await only([p.project]);
    assert.equal(await waiting(p.project), true, 'the step of the upkeep is awaited');
    assert.equal(await claimed(), null);
    await end(p);
    assert.equal(await waiting(p.project), false, ending);
    assert.equal(await claimed(), p.project, ending);
    assert.equal((await schedule(p.project)).nodeId, p.director, ending + ': the manager decides');
  }
});

test('the wait ends when only the manager can decide, after eight hours of failures and two hours after the last sign', async () => {
  const cases = [
    // The last sign: the stop itself, the next announced attempt, the end of a planned pause.
    ['a stop nobody answered yet', {age: 2 * HOUR - MINUTE}, [], true],
    ['a stop nobody answered for two hours', {age: 2 * HOUR + MINUTE}, [], false],
    ['a failure that announces its next attempt', {age: 5 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, 5 * HOUR]], true],
    ['an announced attempt that never came', {age: 5 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 2 * HOUR}, 4 * HOUR + MINUTE]], false],
    ['a longer delay announced by an earlier entry', {age: 7 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, 7 * HOUR], [{reason: 'proposal_failed', retryAfterSeconds: 60}, 3 * HOUR]], true],
    ['an unreadable delay', {age: 3 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 'soon'}, 3 * HOUR]], false],
    ['a negative delay', {age: 3 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: -5}, 2 * HOUR - MINUTE]], true],
    ['a delay beyond a day counts as one day', {age: 27 * HOUR}, [[{reason: 'release_unqualified', retryAfterSeconds: 90 * HOUR}, 26 * HOUR + MINUTE]], false],
    ['a planned pause', {age: 9 * HOUR}, [[{nextAttemptAt: new Date(Date.now() + 5 * HOUR * 1000).toISOString()}, 9 * HOUR, 'developer_native_dispatch_paused']], true],
    ['a planned pause that ended long ago', {age: 9 * HOUR}, [[{nextAttemptAt: new Date(Date.now() - 3 * HOUR * 1000).toISOString()}, 9 * HOUR, 'developer_native_dispatch_paused']], false],
    ['a pause with an unreadable end', {age: 9 * HOUR}, [[{nextAttemptAt: 'tomorrow'}, 1, 'developer_native_dispatch_paused']], false],
    // Without credit no manager can decide anything, however long it lasts and whatever failed before.
    ['a pause for want of credit', {age: 30 * HOUR}, [[{reason: 'proposal_failed', handOver: true, retryAfterSeconds: 900}, 29 * HOUR], [{reason: 'provider_credit', nextAttemptAt: new Date(Date.now() + 10 * MINUTE * 1000).toISOString()}, 5 * MINUTE, 'developer_native_dispatch_paused']], true],
    ['a pause for want of credit that nobody looks after', {age: 30 * HOUR}, [[{reason: 'provider_credit', nextAttemptAt: new Date(Date.now() - 3 * HOUR * 1000).toISOString()}, 3 * HOUR, 'developer_native_dispatch_paused']], false],
    // Failures for another reason than a missing deployment.
    ['failures of almost eight hours', {age: 8 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 900}, 8 * HOUR - MINUTE], [{reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, HOUR]], true],
    ['failures of more than eight hours', {age: 9 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 900}, 8 * HOUR + MINUTE], [{reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, HOUR]], false],
    ...['release_unqualified', 'standing_release_unqualified'].flatMap(reason => [
      [`${reason} of many hours`, {age: 30 * HOUR}, [[{reason, retryAfterSeconds: 900}, 30 * HOUR], [{reason, retryAfterSeconds: 900}, HOUR]], true],
      [`failures after ${reason} count from there`, {age: 30 * HOUR}, [[{reason: 'proposal_failed', retryAfterSeconds: 900}, 29 * HOUR], [{reason, retryAfterSeconds: 900}, 7 * HOUR], [{reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, 6 * HOUR]], true],
    ]),
    // The upkeep recorded that trying again gives the same answer.
    ['a step only the manager can make', {}, [[{reason: 'owner_rejected_these_terms', handOver: true}, 1]], false],
    ['a later entry that no longer says so', {}, [[{reason: 'plan_input_invalid', handOver: true}, 60], [{reason: 'proposal_failed', retryAfterSeconds: 900}, 1]], true],
    ['anything but true', {}, [[{reason: 'proposal_failed', handOver: 'true'}, 1]], true],
    // What belongs to another approval or another task says nothing about this step.
    ['entries from before the newest approval', {ageSeconds: HOUR}, [[{reason: 'plan_input_invalid', handOver: true}, 2 * HOUR], [{reason: 'proposal_failed'}, 9 * HOUR]], true],
    ['entries of another task', {}, [[{reason: 'plan_input_invalid', handOver: true, taskId: id()}, 1]], true],
  ];
  // The function as it applies today. Whether a task holds a record is decided by a migration of its own.
  await db.query('create function developer_task_without_record(uuid) returns boolean language sql stable as $$select false$$');
  await applyMigration(db, '20261229140000_credit_pause.sql');
  for (const [what, options, notes, expected] of cases) {
    const p = await stopped({ageSeconds: 40 * HOUR, ...options});
    for (const [data, seconds, event] of notes) await note(p, data, seconds, event);
    assert.equal(await owed(p.project), expected, what);
    assert.equal(await waiting(p.project), expected, what);
  }
});

test('while it waits the project is not claimed and its package stays with its worker; then the manager gets it', async () => {
  const project = p => one(db, 'select status,progress_signature,progress_since,lease from work_projects where id=$1', [p.project]);
  for (const [ending, end] of [
    ['a recorded hand-over', p => note(p, {reason: 'plan_input_invalid', handOver: true})],
    ['eight hours of failures', async p => { await note(p, {reason: 'proposal_failed', retryAfterSeconds: 900}, 9 * HOUR); await note(p, {reason: 'proposal_failed', retryAfterSeconds: 6 * HOUR}, HOUR); }],
    ['two silent hours', p => ago('agent_tasks', 'updated_at', p.task, 3 * HOUR)],
  ]) {
    const p = await stopped({ageSeconds: 40 * HOUR});
    // The last pass of the running task had set the inactivity clock long ago.
    await db.query("update work_projects set progress_signature='former',progress_since=now()-interval '5 hours' where id=$1", [p.project]);
    await only([p.project]);
    assert.equal(await claimed(), null, 'the project is not claimed');
    // A pass that already held the project changes nothing either.
    assert.equal((await schedule(p.project)).waiting, true);
    assert.equal(await packageOf(p), 'running');
    assert.equal(await finish(p.project), true);
    assert.deepEqual(await project(p), {status: 'running', progress_signature: null, progress_since: null, lease: null}, 'the wait is no inactivity');

    await end(p);
    assert.equal(await claimed(), p.project, ending);
    assert.equal(await finish(p.project), true);
    assert.equal((await project(p)).status, 'running', ending + ': the first pass afterwards is no stall');
    const session = await schedule(p.project);
    assert.equal(session.nodeId, p.director, ending + ': the manager decides');
    assert.equal(await packageOf(p), 'review');
    assert.equal(await waiting(p.project), false);
  }
});

test('the server and the database know the same names of a missing deployment', () => {
  const server = [...readFileSync('lib/projects/delivery-impediments.ts', 'utf8').match(/^export const RELEASE_UNQUALIFIED=.*$/m)[0].matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
  const database = source(FILE).match(/e\.data->>'reason' in \(([^)]+)\)/)[1].split(',').map(name => name.slice(1, -1));
  assert.deepEqual(database, server);
  assert.equal(server.length, 2);
});

// The tables with production's column lists; the collaborators of a plan's decision are stand-ins, because only its
// window is under test.
let decide;
async function decisionDatabase() {
  decide = await cluster.connect('decide');
  await decide.query(readFileSync('tests/fixtures/first-run-delivery-plan-schema.sql', 'utf8'));
  await decide.query(`create table benchmark_lifecycle_proposals(id text,owner_id uuid,task_id uuid,project_id uuid,snapshot_hash text,proposal jsonb,checkpoint jsonb,created_at timestamptz default now(),expires_at timestamptz);
    create table benchmark_lifecycle_decisions(proposal_id text,owner_id uuid,decision text,developer_approval_id uuid,created_at timestamptz default now());
    create table benchmark_lifecycle_supersessions(proposal_id text);
    alter table project_events alter column id set default gen_random_uuid();
    create function project_provider_mode(p_project uuid) returns boolean language sql stable as $$select false$$;
    create function project_org_accepted_assessment_window(uuid) returns jsonb language sql stable as $$select null::jsonb$$;
    create function project_canonical(p_value jsonb) returns text language sql immutable as $$select p_value::text$$;
    create function developer_task_binding(p_owner uuid,p_task uuid) returns jsonb language sql as $$select '{}'::jsonb$$;
    create function developer_lifecycle_snapshot(p_task uuid) returns jsonb language sql stable as $$select jsonb_build_object('snapshotHash','snapshot','revoked',false,'frozen',false,
      'approvalId',(select a.id from benchmark_native_spending_approvals a where a.task_id=p_task order by a.created_at desc limit 1),
      'missionId',(select j.mission_id from mission_assignments j where j.id=p_task),'position','{}'::jsonb||jsonb_build_object('cumulativeTokens',1,'developmentTokens',1,'developmentCalls',1,
       'completionTokens',1,'completionCalls',1,'assessmentTokens',1,'assessmentCalls',1,'ceilingMicrousd',1))$$;
    create function developer_delivery_position_refusal(s jsonb,cp jsonb) returns text language sql stable as $$select null::text$$;
    create function developer_validate_limits(p_limits jsonb) returns boolean language sql immutable as $$select true$$;
    create function developer_apply_delivery_terms(fresh benchmark_native_spending_approvals,o benchmark_lifecycle_proposals,p_release text) returns jsonb language sql as $$select '{}'::jsonb$$;
    create function developer_delivery_capacity(p_task uuid) returns jsonb language sql stable as $$select '{"guaranteed":true,"shortages":[]}'::jsonb$$;`);
  await decide.query(definition(source(migrations.stallClock), 'project_waiting_on_owner'));
  await predecessors(decide);
  // The terms are recomputed exactly as offered; the comment is the one line of the function that the migration patches.
  await decide.query(`create or replace function public.developer_delivery_terms(s jsonb,cp jsonb,offer jsonb) returns jsonb language plpgsql stable set search_path to 'public','pg_temp' as $$begin
    -- org#>>'{package,status}'<>'running' then 'work_package_not_running'
    return (select proposal-'id' from benchmark_lifecycle_proposals limit 1); end$$;`);
}

test('a plan replaces an approval that can authorize nothing any more, whatever window that one had', async () => {
  await decisionDatabase();
  const ids = {project: id(), mission: id(), task: id(), owner: id(), account: id(), former: id(), grant: id(), package: id(), later: id()}, release = hex('c', 40);
  const figures = {cumulativeTokens: 10, developmentTokens: 5, developmentCalls: 5, completionTokens: 2, completionCalls: 2, assessmentTokens: 2, assessmentCalls: 2, ceilingMicrousd: 10, perCallMicrousd: 1};
  const proposal = {version: 'lifecycle-owner-proposal-v1', authorization: 'delivery-authorization-v1', checkpointSha: hex('b', 40),
    proposed: {...figures, durationSeconds: 2 * 24 * HOUR, windowStartsAt: 'authenticated_commit', delivery: {native: {maxDispatches: 3}}}};
  await decide.query(`insert into work_projects(id,status,phase,organization_version,active_mission_id) values('${ids.project}','running','development',1,'${ids.mission}');
    insert into agent_missions(id,project_id,status) values('${ids.mission}','${ids.project}','blocked');
    insert into mission_assignments(id,mission_id,role,status) values('${ids.task}','${ids.mission}','development','failed');
    insert into agent_tasks(id,kind,status,external) values('${ids.task}','development','blocked','{}');
    insert into benchmark_execution_grants(id,account_id,developer_approval_id) values('${ids.grant}','${ids.account}','${ids.former}');
    insert into project_work_packages(id,project_id,status) values('${ids.package}','${ids.project}','running');
    insert into project_work_package_attempts(package_id,attempt,mission_id) values('${ids.package}',1,'${ids.mission}');
    insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,proposal,checkpoint,expires_at)
     values('proposal','${ids.owner}','${ids.task}','${ids.project}','snapshot','${JSON.stringify(proposal)}','{"checkpointSha":"${hex('b', 40)}"}',now()+interval '3 days');
    insert into benchmark_native_spending_approvals(id,owner_id,task_id,project_id,account_id,deadline,developer_authority,created_at)
     values('${ids.former}','${ids.owner}','${ids.task}','${ids.project}','${ids.account}',now()+interval '1 day','${JSON.stringify({version: 'ordinary-developer-v1', limits: figures})}',now()-interval '1 hour');`);
  // Decides the plan of two days in a transaction that is rolled back.
  let packageStatus;
  const decision = async change => {
    await decide.query('begin');
    try {
      if (change) await decide.query(change);
      const result = await scalar(decide, "select public.developer_lifecycle_decide($1,$2,'proposal','approved',$3)", [ids.owner, ids.task, release]);
      packageStatus = await scalar(decide, 'select status from project_work_packages where id=$1', [ids.package]);
      return {state: result.state, stopped: await scalar(decide, 'select stopped_at is not null from benchmark_execution_grants where id=$1', [ids.grant])};
    } catch (error) { return error.message; } finally { await decide.query('rollback'); }
  };
  const days = n => `update benchmark_native_spending_approvals set deadline=now()+interval '${n} days';`;
  const used = 'update benchmark_native_spending_approvals set consumed_at=now();';
  const ended = approval => `update agent_tasks set external=jsonb_build_object('dispatchStop',jsonb_build_object('approvalId','${approval}'));`;
  const approved = {state: 'approved', stopped: true}, refused = 'Invalid ordinary continuation window';
  // Before the correction a plan could not follow an approval whose window ends later.
  assert.deepEqual(await decision(), approved, 'the former window ends first');
  for (const change of [days(5), days(5) + used, days(5) + ended(ids.former)]) assert.equal(await decision(change), refused);
  const packageIs = status => `update project_work_packages set status='${status}';`;
  assert.deepEqual([await decision(packageIs('review')), packageStatus], [approved, 'review'], 'and its package stayed with the manager');

  await applyMigration(decide, FILE);
  assert.deepEqual(await decision(), approved);
  assert.deepEqual(await decision(days(5) + used), approved, 'its grant was used: a run is granted once');
  assert.deepEqual(await decision(days(5) + ended(ids.former)), approved, 'its dispatch ended without a grant');
  assert.equal(await decision(days(5)), refused, 'an approval that can still be dispatched keeps its window');
  assert.equal(await decision(days(5) + ended(id())), refused, 'the dispatch of another approval says nothing');
  assert.equal(await decision(`update benchmark_lifecycle_proposals set proposal=jsonb_set(proposal,'{proposed,durationSeconds}','-60');` + used), refused, 'a window that is over authorizes nothing');

  // The package of the run is revived with it while no manager decided about it, and only for its newest attempt.
  for (const [status, after] of [['running', 'running'], ['review', 'running'], ['accepted', 'accepted'], ['rejected', 'rejected'], ['repair', 'repair'], ['queued', 'queued'], ['failed', 'failed']]) {
    assert.deepEqual([await decision(packageIs(status)), packageStatus], [approved, after], status);
  }
  assert.deepEqual([await decision(packageIs('review') + `insert into project_work_package_attempts(package_id,attempt,mission_id) values('${ids.package}',2,'${ids.later}');`), packageStatus], [approved, 'review'], 'a newer attempt decides');
  assert.deepEqual([await decision(packageIs('review') + `update project_work_package_attempts set mission_id='${ids.later}';`), packageStatus], [approved, 'review'], 'the package of another mission');
});

test('the terms of a plan accept the package of a run that ended while its manager has not decided about it', async () => {
  const terms = await cluster.connect('terms');
  await terms.query(`create function developer_delivery_plan_check(a jsonb,b jsonb,c jsonb,d text) returns void language sql as $$select null::void$$;
    create function developer_delivery_absent(p jsonb) returns boolean language sql immutable as $$select p is null or p='null'::jsonb$$;
    create function developer_delivery_money(p jsonb) returns numeric language sql immutable as $$select (p#>>'{}')::numeric$$;
    create function developer_delivery_requirements(a jsonb,b jsonb) returns jsonb language plpgsql stable as $$begin raise exception 'every structural fact holds'; end$$;`);
  await terms.query(definition(source(newestFile('developer_delivery_terms')), 'developer_delivery_terms'));
  // Everything the function reads before it computes the ledgers is in order; only the package's status differs.
  const answer = async status => {
    const organization = {authority: {}, taskNodeId: 'node', package: {status}, nodes: [{native: true, completion: true, status: 'active'}], contracts: [{role: 'development'}], window: {decisionId: 'decision', usedPriorCutoffs: []}};
    const snapshot = {deliveryContext: {platform: {maxLedgerMicrousdPerMillion: 10}}, stable: {ledgers: {project: {organizationVersion: 1}, organization}}, position: {}};
    try {
      await scalar(terms, 'select developer_delivery_terms($1,$2,$3)', [JSON.stringify(snapshot), '{}', JSON.stringify({delivery: {basis: {prices: {native: {maximum: {ledgerMicrousdPerMillion: 1}}}}}, checkpointSha: hex('a', 40)})]);
    } catch (error) { return error.message.includes('every structural fact holds') ? 'accepted' : JSON.parse(error.message.replace('DELIVERY_TERMS_UNAVAILABLE: ', '')).reason; }
  };
  const statuses = ['running', 'review', 'accepted', 'rejected', 'repair', 'queued', 'failed'];
  const answers = async () => { const all = {}; for (const status of statuses) all[status] = await answer(status); return all; };
  const refused = Object.fromEntries(statuses.map(status => [status, 'work_package_not_running']));
  assert.deepEqual(await answers(), {...refused, running: 'accepted'});
  const [, former, corrected] = source(FILE).match(/declare body text:=pg_get_functiondef\('public\.developer_delivery_terms[\s\S]*?\$old\$([\s\S]*?)\$old\$,\n\$new\$([\s\S]*?)\$new\$/);
  await terms.query((await scalar(terms, "select pg_get_functiondef('developer_delivery_terms(jsonb,jsonb,jsonb)'::regprocedure)")).replace(former, () => corrected));
  assert.deepEqual(await answers(), {...refused, running: 'accepted', review: 'accepted'});
});

// How a failure of the transport is saved by the preparation it ended.
const PASSING = "update mission_assignments set detail='upstream answered 504';";
test('a coding task that cannot be prepared is decided by the manager of its package and does not end the project', async () => {
  const agent = JSON.stringify({instructions: 'Build', development: true}), input = 'Implement the approved milestone.', scope = hex('a', 64);
  const ids = {project: id(), mission: id(), task: id(), worker: id(), repository: id(), manager: id(), package: id()};
  await decide.query(`insert into managed_agents(id,config,version,archived) values('${ids.worker}','${agent}',1,false);
    insert into work_projects(id,status,phase,organization_version,active_mission_id,approved_hash,approval_hash,deadline,token_allowance,repository_id,repository_full_name)
     values('${ids.project}','running','development',1,'${ids.mission}','${scope}','${scope}',now()+interval '30 days',1000000,'${ids.repository}','example/repository');
    insert into agent_missions(id,project_id,status,token_allowance,actual_tokens,reserved_tokens,calls,max_calls,deadline,repository_id,team) values('${ids.mission}','${ids.project}','running',1000000,0,0,0,8,
     now()+interval '1 day','${ids.repository}',jsonb_build_array(jsonb_build_object('id','${ids.worker}','version',1,'config','${agent}'::jsonb)));
    insert into mission_assignments(id,mission_id,role,agent_id,status,payload,detail,available_at,updated_at) values('${ids.task}','${ids.mission}','development','${ids.worker}','failed',
     jsonb_build_object('approved',true,'development_input','${input}'),'No supported model is configured.',now(),now());
    insert into agent_tasks(id,kind,status,external,agent_id,snapshot,definition_version,initial_input,input,request_id,repository_id,repository_full_name) values('${ids.task}','development','blocked','{}','${ids.worker}',
     '${agent}',1,'${input}','${input}','request','${ids.repository}','example/repository');
    insert into project_runs(id,project_id,mission_id,binding) values('${id()}','${ids.project}','${ids.mission}','{"scopeHash":"${scope}"}');
    insert into project_organization_nodes(id,project_id,kind,status) values('${ids.manager}','${ids.project}','project_director','active');
    insert into project_work_packages(id,project_id,manager_id,scope_hash,status) values('${ids.package}','${ids.project}','${ids.manager}','${scope}','running');
    insert into project_work_package_attempts(package_id,attempt,mission_id) values('${ids.package}',1,'${ids.mission}');
    insert into fixture_standing values('${id()}','${ids.project}');`);
  // One look of the recovery in a transaction that is rolled back.
  const look = async (...changes) => {
    await decide.query('begin');
    try {
      for (const change of changes) await decide.query(change);
      assert.equal(await scalar(decide, 'select recover_project_development_dispatch($1)', [ids.task]), changes.includes(PASSING), 'whether the task is taken up again');
      return await one(decide, `select p.status project,p.impediment is not null impeded,m.status mission,j.status assignment,j.result#>>'{dispatchRecoveryBlocker,minimumAction}' is not null explained,
        (select jsonb_agg(coalesce(e.data->'managerDecides','null')) from project_events e where e.project_id=p.id and e.event='development_dispatch_recovery_blocked') decides
        from work_projects p join agent_missions m on m.id='${ids.mission}' join mission_assignments j on j.mission_id=m.id where p.id='${ids.project}'`);
    } finally { await decide.query('rollback'); }
  };
  const ended = {project: 'blocked', impeded: true, mission: 'blocked', assignment: 'failed', explained: true, decides: [null]};
  assert.deepEqual(await look(dispatchRecovery().replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')), ended, 'the predecessor ended the whole project');
  const manager = {project: 'running', impeded: false, mission: 'blocked', assignment: 'failed', explained: true, decides: [true]};
  assert.deepEqual(await look(), manager);
  assert.deepEqual(await look(`update agent_tasks set external='{"attempted":true,"receipt":{"outcome":"BLOCKED"}}';`), manager, 'a dispatch that failed for good as well');
  // Without a manager who can decide, the project says itself what is missing.
  for (const [what, change] of [
    ['a task outside a package', 'delete from project_work_package_attempts;'],
    ['a package of another scope', `update project_work_packages set scope_hash='${hex('b', 64)}';`],
    ['a manager who was replaced', "update project_organization_nodes set status='replaced';"],
    ['a project whose deadline passed', `update work_projects set deadline=now()-interval '1 minute' where id='${ids.project}';`],
    ['a scope that is no longer approved', `update work_projects set approval_hash='${hex('b', 64)}' where id='${ids.project}';`],
    ['a project without an organization', `update work_projects set organization_version=0 where id='${ids.project}';`],
    ['a project that is not covered', 'delete from fixture_standing;'],
  ]) assert.deepEqual(await look(change), ended, what);

  // The very first preparation saves the input itself, before the task exists. A passing failure of it is repeated;
  // any other failure, and an input that is missing although the task exists, are the manager's.
  const unsaved = "delete from agent_tasks;update mission_assignments set payload=payload-'development_input';update agent_missions set status='blocked';";
  const passing = PASSING.replace(';', ' where true;');
  assert.deepEqual(await look(unsaved, PASSING), {project: 'running', impeded: false, mission: 'running', assignment: 'waiting_external', explained: false, decides: null});
  assert.deepEqual(await look(unsaved), manager, 'a failure that does not pass by itself');
  assert.deepEqual(await look("update mission_assignments set payload=payload-'development_input';", passing), manager, 'an input that is missing although its task exists');
  assert.deepEqual(await look(unsaved, passing, 'delete from project_work_package_attempts;'), ended, 'a mission that works for no package');
});
