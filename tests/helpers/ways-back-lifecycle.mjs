// A made-up covered project in every phase of it, on the service as it is before the ways back of a stop, with the given
// migrations on top. Synthetic projects only; no real identifiers.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startRelease, seed, one, scalar} from './negative-outcomes-lifecycle.mjs';
import {definition, files, source} from './migration-source.mjs';

export const file = suffix => source(files.find(name => name.endsWith(suffix)));
const fixture = name => readFileSync(new URL('../fixtures/' + name + '.sql', import.meta.url), 'utf8');
const between = (text, from, to) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return text.slice(start, end + to.length);
};
// What they stand on, in the order of its migrations. Two of those need more of the service than the captured release
// holds; of them the parts that are read here.
const step = file('_delivery_next_step.sql'), record = file('_run_without_record.sql'), recovery = file('_one_shot_director_recovery.sql');
const replacing = (text, helper, name) => between(text, `create or replace function pg_temp.${helper}`, '$replace$;') + between(text, `do $patch$\ndeclare body text:=pg_get_functiondef('public.${name}(`, 'end $patch$;');
export const EARLIER = ['set check_function_bodies=off', fixture('usage-never-stops-release'), ...['_project_release_phase.sql', '_release_requests_production_build.sql',
  '_project_research_review_recovery.sql', '_director_opening_decision.sql', '_usage_never_stops_covered_projects.sql', '_manager_pause_corrections.sql'].map(file),
definition(step, 'project_delivery_step_owed'), replacing(step, 'delivery_step_replace', 'project_waiting_on_owner'),
...['_ordered_work_material.sql', '_ordered_work_corrections.sql', '_orders_follow_the_lead.sql', '_refused_plan_revised.sql', '_failures_and_owner_words_first.sql',
  '_specification_reads_repository.sql', '_replaced_plans_are_over.sql'].map(file), fixture('start-capacity-schema'),
...['_start_capacity.sql', '_direct_package_staff.sql', '_package_pair_assesses.sql'].map(file),
between(record, 'create table if not exists public.developer_granted_runs(', 'for each statement execute function public.developer_granted_runs_immutable();'),
definition(record, 'developer_run_without_record'), definition(record, 'developer_task_without_record'), replacing(record, 'run_record_replace', 'project_delivery_step_owed'),
...['_worker_serves_every_project.sql', '_plan_pause_counts_repetitions.sql', '_a_step_has_time_to_think.sql'].map(file),
// The recovery of a provider trial is only defined here, because the opening of a project changes its session.
recovery.slice(recovery.indexOf('create function public.project_admit_director_recovery'), recovery.indexOf('-- Preserve the installed claimant')), file('_covered_projects_open_themselves.sql'),
// An uncovered resume looks for work of earlier recoveries first, and there is none here. The account of the benchmark here is a developer's.
...[['_retained_package_transport_retry.sql', 'project_org_retained_transport_failure'], ['_retained_transport_watchdog.sql', 'project_org_retained_transport_watchdog_receipt']].map(([from, name]) => between(file(from), `CREATE FUNCTION public.${name}(`, '$function$;')),
...['project_org_management_archive_retry', 'project_org_native_dispatch_wait', 'project_org_approved_management_retry'].map(name => `create or replace function public.${name}(uuid,uuid) returns jsonb language sql as 'select null::jsonb'`),
"create function benchmark_effective_account_cap_benchmark(uuid) returns bigint language sql as 'select null::bigint'",
between(file('_ordinary_developer_authority.sql'), 'create function benchmark_effective_account_cap(', '$$;').replace('create', 'create or replace')];

// Rows are written as stored records, without the guards that admit them live.
export const put = async (db, statement, args = []) => {
  await db.query('set session_replication_role=replica');
  try { return await db.query(statement, args); } finally { await db.query('set session_replication_role=origin').catch(() => {}); }
};
// Every case of a table starts from the same rows.
export const apart = async (db, work) => { await db.query('begin'); try { return await work(); } finally { await db.query('rollback'); } };
export const uuid = db => scalar(db, 'select gen_random_uuid() id');

// An approval of the coding task as the service saves it: with the time its run may take, in hours, and the state it starts from.
export async function approval(db, ids, {ago = 1, takes = 4, ends = 48, start = null, run = null, task = ids.developmentJob} = {}) {
  const id = await uuid(db);
  await put(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,project_id,mission_assignment_id,task_id,developer_authority,previous_developer_approval_id,created_at)
    select $1,$2,$3,$4,$5,'example/demo-game','fixture-model',repeat('a',64),1000,now()+$6*interval '1 hour',$7,$8,$8,$9,(select a.id from public.benchmark_native_spending_approvals a where a.task_id=$8 order by a.created_at desc limit 1),now()-$10*interval '1 hour'`,
  [id, ids.owner, ids.actor, ids.chat, ids.account, ends, ids.project, task, JSON.stringify({version: 'ordinary-developer-v1', scopeHash: ids.scope,
    delivery: {native: {run: {timeoutSeconds: takes * 3600}}, basis: {checkpoint: start}}}), ago]);
  if (run) await put(db, 'insert into public.developer_granted_runs(approval_id,grant_id,task_id,run_id,run_attempt) values($1,gen_random_uuid(),$2,$3,1)', [id, task, run]);
  return id;
}

// Everything of the schema that a migration can change, and every stored row.
export const functions = db => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text)) from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
export const rules = db => scalar(db, `select jsonb_object_agg(conrelid::regclass||' '||conname,pg_get_constraintdef(oid)) from pg_constraint where connamespace='public'::regnamespace`);
export async function records(db) {
  const names = (await db.query("select relname from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1")).rows.map(r => r.relname);
  const {rows} = await db.query(names.map(name => `select '${name}' name,coalesce(jsonb_agg(to_jsonb(x)),'[]') records from public."${name}" x`).join(' union all '));
  return Object.fromEntries(rows.map(r => [r.name, r.records]));
}

// Two templates: the service with the first of the given migrations ('was') and with all of them ('now').
export async function startWaysBack(before, after) {
  const release = await startRelease(), names = {};
  let copies = 0;
  // A copy of a prepared database. Its own name makes it the template of further copies.
  const copy = async (template = 'now') => { const db = await release.fresh(names[template] ?? template); return {db, name: 'scenario_' + ++copies}; };
  try {
    for (const [name, template, parts] of [['was', 'patched', [...EARLIER, ...before]], ['now', 'was', after]]) {
      const made = await copy(template);
      for (const part of parts) await made.db.query(part);
      names[name] = made.name;
    }
  } catch (error) { await release.stop(); throw error; }

  // A project whose plan of one milestone was written, reviewed and approved ten days ago. In development its first coding
  // run went to GitHub; in a later phase its code is verified and its package accepted.
  async function planned({covered = true, shape = 'direct', phase = 'development', template = 'now', run = {}, inside = null} = {}) {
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
  return {copy, planned, stop: release.stop};
}
