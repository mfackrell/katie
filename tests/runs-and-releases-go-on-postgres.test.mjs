import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, tick, events, one, scalar} from './helpers/negative-outcomes-lifecycle.mjs';
import {definition} from './helpers/migration-source.mjs';

// Coding runs, their results and releases of a covered project go on. This suite runs the migration exactly as written
// over the release's own definitions and the migrations it stands on, through the calls of the service, on a covered
// project and on one that is not. Synthetic projects only; no real identifiers.
const dir = new URL('../supabase/migrations/', import.meta.url);
const file = suffix => readFileSync(new URL(readdirSync(dir).find(name => name.endsWith(suffix)), dir), 'utf8');
const fixture = name => readFileSync(new URL('./fixtures/' + name + '.sql', import.meta.url), 'utf8');
const between = (text, from, to) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return text.slice(start, end + to.length);
};
const sql = file('_runs_and_releases_go_on.sql');
// What it stands on, in the order of its migrations. Two of those need more of the service than the captured release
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
...['_worker_serves_every_project.sql', '_plan_pause_counts_repetitions.sql', '_covered_projects_open_themselves.sql', '_a_step_has_time_to_think.sql',
  '_every_stop_way_back.sql', '_release_way_back.sql'].map(file)];
const CREATED = {project_release_return: 'uuid', project_result_unsettled: 'uuid'};
const PATCHED = ['project_coding_plan_ended', 'project_org_schedule', 'project_release_way_back', 'project_settle_unknown_calls'];
const LOST = 'The answer to one request of this work was lost on its way. The finished result is decided as soon as that is cleared up.';

let release, was, now_, copies = 0;
// A copy of a prepared database. Its own name makes it the template of further copies.
const copy = async (template = now_) => { const db = await release.fresh(template); return {db, name: 'scenario_' + ++copies}; };
before(async () => {
  release = await startRelease();
  const first = await copy('patched');
  for (const part of EARLIER) await first.db.query(part);
  was = first.name;
  const second = await copy(was);
  await second.db.query(sql);
  now_ = second.name;
}, {timeout: 600000});
after(async () => { await release?.stop(); });

// Rows are written as stored records, without the guards that admit them live.
const put = async (db, statement, args = []) => {
  await db.query('set session_replication_role=replica');
  try { return await db.query(statement, args); } finally { await db.query('set session_replication_role=origin').catch(() => {}); }
};
const uuid = db => scalar(db, 'select gen_random_uuid() id');
const functions = db => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);

test('the migration adds and changes the named functions, touches no record, runs twice and leaves anything unexpected alone', async () => {
  const {db} = await copy(was), old = await functions(db);
  assert.match(sql, /^begin;/); assert.match(sql, /^commit;\s*$/m);
  assert.doesNotMatch(sql.replace(/\$\$[\s\S]*?\$\$/g, ''), /^\s*(insert|update|delete|drop table|truncate)\b/im, 'no record is changed');
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(sql);
  const now = await functions(db), names = keys => keys.map(key => now[key][0]).sort();
  assert.deepEqual(names(Object.keys(now).filter(key => !old[key])), Object.keys(CREATED));
  assert.deepEqual(names(Object.keys(now).filter(key => old[key] && old[key][1] !== now[key][1])), PATCHED);
  for (const key of Object.keys(old)) assert.deepEqual(now[key].slice(2), old[key].slice(2), key + ' keeps its privileges and settings');
  for (const [name, args] of Object.entries(CREATED)) {
    const [, , definer, settings] = now[Object.keys(now).find(key => key.startsWith(name + '('))];
    assert.deepEqual([definer, settings], [true, ['search_path=public, pg_temp']], name);
    for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]])
      assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3) p', [role, `public.${name}(${args})`, 'execute']), allowed, name + ' ' + role);
  }
  await db.query(sql);
  assert.deepEqual(await functions(db), now, 'a second run changes nothing');

  const other = (await copy(was)).db, refused = async message => {
    const untouched = await functions(other);
    await assert.rejects(other.query(sql), message); await other.query('rollback');
    assert.deepEqual(await functions(other), untouched);
  };
  await other.query('alter function public.project_release_way_back(integer,integer) rename to elsewhere');
  await refused(/The way back of every stop and of every release is required first/);
  await other.query('alter function public.elsewhere(integer,integer) rename to project_release_way_back');
  const body = await scalar(other, "select pg_get_functiondef('public.project_org_schedule(uuid,uuid)'::regprocedure) d"), statement = ' PERFORM public.project_org_supersede_exceptions(p_project);\n';
  assert.equal(body.split(statement).length, 2);
  for (const [times, text] of [[0, body.replace(statement, ' NULL;\n')], [2, body.replace(statement, statement + statement)]]) {
    await other.query(text);
    await refused(new RegExp(`Unexpected definition of project_org_schedule\\(uuid,uuid\\): the statement to change occurs ${times} times`));
  }
});

// A coding mission has passed its review a moment ago; its package waits for the decision of the lead.
async function reviewed({covered = true, template = now_, ...options} = {}) {
  const {db} = await copy(template), ids = await seed(db, {shape: 'direct', covered, state: null, ...options});
  await put(db, `update public.work_projects set phase='development',milestone_index=0,verified_sha=null,preview=null,active_mission_id=$2 where id=$1`, [ids.project, ids.developmentMission]);
  await put(db, `update public.agent_missions set deadline=now()+interval '2 days' where id=$1`, [ids.developmentMission]);
  await put(db, `update public.project_work_packages set status='running',evidence=null where id=$1`, [ids.package]);
  await put(db, 'delete from public.project_organization_decisions where project_id=$1', [ids.project]);
  return {db, ids};
}
// A call of the given job: by default its answer never came.
async function call(db, job, {status = 'uncertain', tokens = null, receipt = null, minutes = 5} = {}) {
  const id = await uuid(db);
  await put(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status,provider_receipt,created_at) values($1,$2,gen_random_uuid(),'openai:fixture-model',20000,$3,$4,$5,now()-$6*interval '1 minute')`,
    [id, job, tokens, status, receipt && JSON.stringify({version: 1, receipt}), minutes]);
  return id;
}
const asked = async (db, ids) => scalar(db, `select count(*)::int n from public.agent_missions where project_id=$1 and project_kind='management' and status='running'`, [ids.project]);
const settled = db => scalar(db, 'select public.project_standing_resume_due() r').then(answer => [answer.settled, answer.failed]);

test('a finished coding result whose answer to one call was lost is decided when that is cleared up, and nobody is asked before', async () => {
  const {db, ids} = await reviewed(), lost = await call(db, ids.developmentJob);
  assert.deepEqual(await tick(db), {claimed: true, schedule: {waiting: true, detail: LOST}, action: 'wait', detail: LOST});
  assert.equal(await asked(db, ids), 0);
  assert.equal(await scalar(db, 'select decision_needed from public.project_organization_nodes where id=$1', [ids.root]), false);
  assert.deepEqual(await settled(db), [[], []], 'its receipt can still arrive');
  await put(db, "update public.mission_calls set created_at=now()-interval '61 minutes' where id=$1", [lost]);
  assert.deepEqual(await settled(db), [[lost], []]);
  assert.ok((await tick(db)).schedule.missionId, 'now the lead decides');
  assert.equal(await asked(db, ids), 1);

  // The scheduler answers only the worker that holds the project.
  const other = await reviewed(); await call(other.db, other.ids.developmentJob);
  await assert.rejects(other.db.query('select public.project_org_schedule($1,gen_random_uuid())', [other.ids.project]), /Project lease required/);
});

test('only a call of the finished work itself holds its decision, and only in a covered project', async () => {
  const lead = async (options, work) => { const {db, ids} = await reviewed(options); await work(db, ids); const {schedule} = await tick(db); return schedule.missionId ? 'asked' : schedule.detail; };
  const account = (db, ids, state) => put(db, `with a as (insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_project_id,developer_task_id) values(gen_random_uuid(),'developer',$1,1000000,$2,$3) returning id)
    insert into public.benchmark_budget_calls(account_id,request_key,model,reserved_tokens,state) select id,gen_random_uuid(),'fixture-model',1000,$4 from a`, [ids.actor, ids.project, ids.developmentJob, state]);
  assert.equal(await lead({}, () => {}), 'asked');
  assert.equal(await lead({}, (db, ids) => call(db, ids.developmentJob, {status: 'completed', tokens: 900})), 'asked', 'a call with its usage');
  assert.equal(await lead({}, (db, ids) => call(db, ids.developmentJob, {status: 'reserved'})), LOST, 'a call that nobody marked');
  assert.equal(await lead({}, (db, ids) => account(db, ids, 'unresolved')), LOST, 'a call of the coding run');
  assert.equal(await lead({}, (db, ids) => account(db, ids, 'settled')), 'asked');
  assert.equal(await lead({}, (db, ids) => call(db, ids.decisionJob)), 'asked', 'a call of another mission');
  assert.equal(await lead({covered: false}, (db, ids) => call(db, ids.developmentJob)), 'asked', 'a project that is not covered keeps its order');
  assert.equal(await lead({template: was}, (db, ids) => call(db, ids.developmentJob)), 'asked', 'before, the lead was asked and refused');
});

test('a finished project is closed when every one of its calls has an outcome', async () => {
  const {db, ids} = await (async () => { const {db} = await copy(); return {db, ids: await seed(db, {shape: 'direct', covered: true, state: 'completed'})}; })();
  const lost = await call(db, ids.decisionJob);
  assert.equal((await tick(db)).detail, LOST, 'the lost call may be one of any mission');
  await put(db, "update public.mission_calls set created_at=now()-interval '61 minutes' where id=$1", [lost]);
  assert.deepEqual(await settled(db), [[lost], []]);
  assert.notEqual((await tick(db)).detail, LOST);
});

test('a call that was answered without its usage is settled like one that was not answered', async () => {
  const {db, ids} = await reviewed();
  const silent = await call(db, ids.developmentJob, {receipt: {id: 'fixture', usage: null}, minutes: 61}), early = await call(db, ids.developmentJob, {receipt: {id: 'fixture', usage: null}, minutes: 59});
  const said = await call(db, ids.developmentJob, {receipt: {id: 'fixture', usage: {total_tokens: 700}}, minutes: 61});
  assert.deepEqual(await settled(db), [[silent], []], 'a stored usage is never replaced');
  assert.deepEqual(await one(db, "select status,actual_tokens,provider_receipt#>>'{receipt,id}' receipt from public.mission_calls where id=$1", [silent]), {status: 'completed', actual_tokens: 20000, receipt: 'fixture'});
  assert.deepEqual((await events(db, ids.project, 'unknown_call_settled')).map(event => [event.data.callId, event.data.basis.split('. ')[0]]), [[silent, 'The provider answered this call without its usage']]);
  await put(db, "update public.mission_calls set created_at=now()-interval '61 minutes' where id=$1", [early]);
  assert.deepEqual(await settled(db), [[early], []]);
  assert.equal(await scalar(db, 'select status from public.mission_calls where id=$1', [said]), 'uncertain');
});

// The mission that wrote the approved plan.
const specified = (db, ids) => put(db, `insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome,created_at) values($1,gen_random_uuid(),'specification',0,0,'{}','{"specification_reviewed":true}',now()-interval '10 days')`, [ids.project]);

// A finished project whose release has failed in its second try. `now` and `before` are what the two tries leave as evidence.
const BASE = 'ba'.repeat(20), INTEGRATION = 'ce'.repeat(20), REFUSED = {failures: ['opens: Expected element is not visible']};
async function refusedRelease({now = REFUSED, before = REFUSED, reason = 'preview_acceptance_failed', covered = true, template = now_, integrated = true} = {}) {
  const {db} = await copy(template), ids = await seed(db, {shape: 'direct', covered, state: 'completed'}), release_ = await uuid(db);
  await put(db, "update public.work_projects set status='completed',result='Delivered.',deadline=now()+interval '30 days',approval_hash=approved_hash where id=$1", [ids.project]);
  await specified(db, ids);
  await put(db, `insert into public.project_releases(id,project_id,verified_sha,task_id,issue_number,repository,development_run_id,scope_prefixes,scope_hash,contract_hash,authorization_id,state,attempt,retries,failure_reason,failure_evidence,failed_at,base_sha,integration_sha)
    select $2,id,verified_sha,$3,7,'example/project',8,'["lib/widgets/"]',approved_hash,repeat('c',64),gen_random_uuid(),'failed',2,1,$4,$5,now()-interval '1 day',$6,$7 from public.work_projects where id=$1`,
  [ids.project, release_, ids.developmentJob, reason, JSON.stringify(now), integrated ? BASE : null, integrated ? INTEGRATION : null]);
  if (before) await put(db, `insert into public.project_events(project_id,event,data,created_at) values($1,'project_release_retried',$2,now()-interval '2 days')`, [ids.project, JSON.stringify({releaseId: release_, failureEvidence: before})]);
  const back = async () => { const {tried, failed} = await scalar(db, 'select public.project_release_way_back(900,21600) r'); return {returned: tried.filter(one => one.returned).map(one => one.releaseId), again: tried.length + failed.length > tried.filter(one => one.returned).length}; };
  return {db, ids, release: release_, back, project: () => one(db, 'select status,phase,verified_sha verified,baseline_sha baseline,spec is null and approved_hash is null and approval_hash is null as open from public.work_projects where id=$1', [ids.project])};
}

test('a release that is refused for its product in two tries returns the plan, and the next version starts from the refused commit', async () => {
  for (const [reason, finding] of [['preview_acceptance_failed', REFUSED], ['live_acceptance_failed', REFUSED], ['qualification_failed', {findings: ['The complete checks fail with the finished product.']}]]) {
    const {db, ids, release: id, back, project} = await refusedRelease({reason, now: finding, before: finding});
    assert.deepEqual(await back(), {returned: [id], again: false}, reason);
    assert.deepEqual(await project(), {status: 'running', phase: 'specification', verified: INTEGRATION, baseline: BASE, open: true});
    const [{data}] = await events(db, ids.project, 'plan_revision');
    assert.deepEqual([data.reason, data.stop, data.findings[0]], ['plan_returned', 'release', Object.values(finding)[0][0]]);
    assert.equal(await scalar(db, 'select state from public.project_releases where id=$1', [id]), 'failed', 'its record stays');
    assert.deepEqual(await back(), {returned: [], again: false}, 'it is over');
  }
  // The commit of an earlier try is no base when the last one was refused before there was one.
  const early = await refusedRelease({integrated: false}), {verified, baseline} = await early.project();
  assert.deepEqual((await early.back()).returned, [early.release]);
  assert.deepEqual(await early.project(), {status: 'running', phase: 'specification', verified, baseline, open: true});
});

test('any other failed release is only tried again', async () => {
  const again = async (options, work = () => {}) => { const x = await refusedRelease(options); await work(x); const was_ = await x.project(), answer = await x.back(); assert.deepEqual(await x.project(), was_); assert.deepEqual(answer.returned, []); return answer.again; };
  assert.equal(await again({before: null}), true, 'the first try');
  assert.equal(await again({before: {url: 'https://example.com', failures: []}}), true, 'the try before failed for another reason');
  assert.equal(await again({now: {findings: []}, reason: 'qualification_failed'}), true, 'the main branch fails too');
  assert.equal(await again({now: {url: 'https://example.com'}, reason: 'preview_acceptance_infrastructure'}), true, 'the platform');
  const later = (status, chat) => ({db, ids}) => put(db, `insert into public.work_projects select (jsonb_populate_record(p,jsonb_build_object('id',gen_random_uuid(),'request_id','later','status',$2::text,'created_at',now()+interval '1 minute','chat_id',case when $3 then p.chat_id else gen_random_uuid() end,'spec',null))).* from public.work_projects p where id=$1`, [ids.project, status, chat]);
  assert.equal(await again({}, later('running', true)), true, 'its owner speaks to a newer project in this conversation');
  assert.equal(await again({template: was}), true, 'before, the same product was only tried again');
  // A person's word holds, and a project that is not covered keeps its order.
  assert.equal(await again({}, ({db, ids}) => put(db, `insert into public.project_events(project_id,event,data) values($1,'stop','{"previous_status":"completed"}')`, [ids.project])), false);
  assert.equal(await again({covered: false}), false);
  const elsewhere = await refusedRelease(); await later('running', false)(elsewhere);
  assert.deepEqual((await elsewhere.back()).returned, [elsewhere.release], 'a newer project of another conversation changes nothing');
});

// A coding task whose last run has ended with this stop. `starts` is the work that each of its runs began with, the oldest first.
const NOTHING = 'NATIVE_REPAIR_NO_PROGRESS: no file that the approved plan allows was changed', NAMED = ' Changes outside of the approved paths were put back: components/board.tsx, lib/shared.ts';
async function endedRun({starts = ['implementation', 'implementation'], kind = 'no_progress', phase = 'implementation', detail = NOTHING + '.' + NAMED, verification, template = now_} = {}) {
  const {db, ids} = await reviewed({template}), account = await uuid(db); await specified(db, ids);
  await put(db, `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_project_id,developer_task_id) values($1,'developer',$2,1000000,$3,$4)`, [account, ids.actor, ids.project, ids.developmentJob]);
  let previous = null;
  for (const [i, nextAction] of starts.entries()) {
    const approval = await uuid(db), checkpoint = {nextAction, verification: nextAction === 'repair' ? {passed: false, failedStages: ['build'], failures: 1} : {passed: false, failedStages: [], failures: 0}};
    await put(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,created_at)
      select $1,gen_random_uuid(),$2,p.chat_id,$3,'example/project','fixture-model',repeat('a',64),1000,now()+interval '1 day',p.id,$5,$5,$6,$8,now()-$7*interval '1 hour' from public.work_projects p where p.id=$4`,
    [approval, ids.actor, account, ids.project, ids.developmentJob, JSON.stringify({version: 'ordinary-developer-v1', delivery: {basis: {checkpoint}}}), 20 - i, previous]);
    previous = approval;
    await put(db, 'insert into public.developer_granted_runs(approval_id,grant_id,task_id,run_id,run_attempt) values($1,gen_random_uuid(),$2,$3,1)', [approval, ids.developmentJob, String(i + 1)]);
  }
  await put(db, "update public.agent_missions set status='blocked' where id=$1", [ids.developmentMission]);
  await put(db, "update public.agent_tasks set status='blocked',external=$2 where id=$1", [ids.developmentJob, JSON.stringify({receipt: {run_id: String(starts.length), stop: kind, stopDetail: {kind, phase, detail, ...(verification ? {verification} : {})}}})]);
  const over = await scalar(db, 'select public.project_coding_plan_ended($1)', [ids.developmentJob]), [revision] = await events(db, ids.project, 'plan_revision');
  return over ? revision.data.findings : null;
}

test('a plan that allows too few paths goes back with the paths that its coding runs wanted to change', async () => {
  assert.deepEqual(await endedRun(), ['A coding run changed no file that the plan allows.' + NAMED]);
  assert.deepEqual(await endedRun({starts: ['implementation', 'repair', 'implementation']}), ['A coding run changed no file that the plan allows.' + NAMED]);
  assert.equal(await endedRun({starts: ['implementation']}), null, 'one run can be wrong');
  assert.equal(await endedRun({starts: ['repair', 'implementation']}), null, 'the run before had something to repair');
  assert.equal(await endedRun({kind: 'scope_or_authority', detail: 'NATIVE_PROJECT_SCOPE_FAILED: No file was changed'}), null, 'a run that changed nothing says nothing about the plan');
  assert.equal(await endedRun({template: was}), null, 'before, the same plan got one run after the other');
  // A repair that brings nothing goes back as before, and says too what was put back.
  const failed = {passed: false, failedStages: ['build'], failures: 1, summary: 'The page has no board.'}, repair = {starts: ['implementation', 'repair'], phase: 'repair', verification: failed};
  const finding = 'A coding run ended with what an earlier run for the same plan had started with (build): The page has no board.';
  assert.deepEqual(await endedRun({...repair, detail: 'NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged'}), [finding]);
  assert.deepEqual(await endedRun({...repair, detail: 'NATIVE_REPAIR_NO_PROGRESS: repair left source unchanged.' + NAMED}), [finding + NAMED]);
  assert.deepEqual(await endedRun({...repair, kind: 'plan_exhausted', detail: 'NATIVE_PLAN_EXHAUSTED: no round left.'}), [finding]);
});
