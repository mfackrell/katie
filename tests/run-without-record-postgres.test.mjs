import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';

// A granted coding run that left no usable record is a fact the database derives from two records: the workflow run the
// trusted host named when it took the grant, and the checkpoint evidence the service stored after that run was over.
// The position of the task is then the checkpoint that run started from, and the first-run baseline is attested again
// while every granted run left no record. In a covered project a failed look at an accepted run is no failed attempt of the
// assignment that waits for it, and a late look never reopens a stopped task. The time after which the manager decides
// about a stopped task counts from its latest dispatch. A task without any saved work is not handed over at once, and an attempt that was
// sent back without any goes on when its plan can be made. The functions are loaded exactly as the migrations define them
// into an isolated PostgreSQL with production's column lists. Synthetic rows only; no real identifiers.
const dir = 'supabase/migrations/', migration = '20261222110700_run_without_record.sql';
const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
const source = file => readFileSync(dir + file, 'utf8');
const definition = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) return null;
  const end = sql.indexOf('$function$;', start);
  assert.ok(end > start, `${name} is terminated`);
  return sql.slice(start, end + '$function$;'.length);
};
// The newest definition before the migration under test, which patches or replaces it.
const predecessor = name => {
  const found = files.filter(file => file < migration && definition(source(file), name));
  assert.ok(found.length, `${name} is defined by a migration`);
  return definition(source(found.at(-1)), name);
};
const uuid = tail => '30000000-0000-4000-8000-0000000000' + tail;
const ids = {project: uuid('a1'), mission: uuid('b1'), task: uuid('c1'), account: uuid('d1'), root: uuid('e1'), plan: uuid('e2'), owner: uuid('f8')};
const hex = (c, n) => c.repeat(n), scope = hex('a', 64), base = hex('b', 40), release = hex('c', 40), saved = hex('d', 40);
const baseline = {kind: 'first-run-baseline', version: 1, taskId: ids.task, projectId: ids.project, scopeHash: scope, checkpointSha: base, runId: ''};
const binding = {projectId: ids.project, baseSha: base, baselineSha: hex('9', 40)};
const patched = ['developer_delivery_continuation_plan', 'developer_delivery_position_refusal', 'developer_first_run_baseline'];
const claims = ['claim_mission_work_release', 'claim_mission_work_release_epoch'], store = 'developer_checkpoint_evidence_store', look = 'save_project_development_dispatch', nextStep = 'project_delivery_step_owed', pending = 'developer_checkpoint_evidence_pending';
const packages = ['developer_delivery_state', 'project_org_revive_reviewed_package'], changed = [...patched, ...claims, store, look, nextStep, pending, ...packages];
const added = ['developer_issue_run_grant', 'developer_run_position', 'developer_run_without_record', 'developer_task_without_record'];

let cluster, db;
const value = async (sql, args = [], client = db) => Object.values((await client.query(sql, args)).rows[0] ?? {none: null})[0];
const within = async check => { await db.query('begin'); try { return await check(); } finally { await db.query('rollback'); } };
let parts = 0;
const part = async check => { const name = `part${++parts}`; await db.query(`savepoint ${name}`); try { return await check(); } finally { await db.query(`rollback to savepoint ${name}`); } };
const definitions = async client => (await client.query(`select p.proname name, md5(pg_get_functiondef(p.oid)) md5, coalesce(array_to_string(p.proacl,','),'') acl, p.prosecdef definer, p.proconfig config
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1) order by 1`, [[...changed, ...added]])).rows;
// The claim of the next assignment, reduced to the statement this migration changes, as production runs it. The second
// function never repeats an assignment of a project whose package execution is authorized one by one.
const claim = (signature, repeats = '') => `create function public.${signature} returns jsonb language plpgsql set search_path to 'public' as $function$
begin
 update mission_assignments j0 set status=case when attempts<2 and not exists(select 1 from project_director_recoveries recovery where recovery.assignment_id=j0.id)${repeats}
 then 'queued' else 'failed' end,lease=null,lease_until=null,detail='Worker lease expired; prior model-call reservation remains charged.',updated_at=now()
 where j0.status='running' and lease_until<=now();
 return null;
end $function$;`;

// The save of a mission worker without its checks of the lease and the binding. The rest is the text of its migration.
const save = () => {
  const sql = source('20261027201000_development_dispatch_recovery.sql'), from = sql.indexOf(" IF p_status NOT IN ('dispatching'"), to = sql.indexOf('END $$;', from);
  assert.ok(from > 0 && to > from);
  return `create function public.${look}(p_id uuid,p_lease uuid,p_status text,p_detail text,p_external jsonb) returns jsonb language plpgsql set search_path to 'public' as $function$
declare p work_projects; t agent_tasks;
begin
 select w.* into p from mission_assignments j join agent_missions m on m.id=j.mission_id join work_projects w on w.id=m.project_id where j.id=p_id;
 select * into t from agent_tasks where id=p_id for update;
${sql.slice(from, to)}end $function$;`;
};

async function install(client) {
  await client.query('create role anon nologin; create role authenticated nologin; create role service_role nologin;').catch(() => {});
  // Production gives these roles every right on a new table and a new function.
  await client.query(['tables', 'functions'].map(kind => `alter default privileges in schema public grant all on ${kind} to anon,authenticated,service_role;`).join(''));
  await client.query(readFileSync('tests/fixtures/first-run-delivery-plan-schema.sql', 'utf8'));
  await client.query(`alter table agent_tasks add primary key(id); alter table benchmark_native_spending_approvals add primary key(id);
    alter table benchmark_execution_grants add primary key(id); alter table benchmark_execution_grants alter column id set default gen_random_uuid();
    alter table project_events alter column id set default gen_random_uuid(); alter table project_events alter column created_at set default clock_timestamp();
    create table developer_native_release_handoffs(approval_id uuid, pregrant jsonb);
    create table project_director_recoveries(assignment_id uuid);`);
  await client.query(source('20261218120000_developer_checkpoint_evidence.sql'));
  await client.query(predecessor('developer_delivery_platform'));
  // Collaborators that are not under test: the stored lineage, the live binding, a guaranteed capacity, the pregrant
  // evidence of an older transport and the settlement of abandoned calls.
  await client.query(`create function developer_delivery_lineage(p_approval uuid) returns jsonb language sql stable as
      $$ select developer_authority->'deliveryAuthorization' from benchmark_native_spending_approvals where id=p_approval $$;
    create function developer_task_binding(p_owner uuid, p_task uuid) returns jsonb language sql stable as
      $$ select jsonb_build_object('binding',(select a.developer_authority->'binding' from benchmark_native_spending_approvals a where a.task_id=p_task and a.previous_developer_approval_id is null limit 1),
          'project',jsonb_strip_nulls(jsonb_build_object('status',p.status,'deadline',p.deadline,'completion_contract',p.completion_contract)),
          'mission',jsonb_build_object('status',m.status),'task',(select to_jsonb(t) from agent_tasks t where t.id=p_task))
         from mission_assignments j join agent_missions m on m.id=j.mission_id join work_projects p on p.id=m.project_id where j.id=p_task $$;
    create function developer_delivery_capacity(p_task uuid) returns jsonb language sql stable as
      $$ select jsonb_build_object('guaranteed',true,'remaining',jsonb_build_object('native',jsonb_build_object('calls',1)),'approvalId',(select a.id from benchmark_native_spending_approvals a
          where a.task_id=p_task and a.developer_authority is not null and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=a.id) limit 1)) $$;
    create function developer_pregrant_evidence(p_approval uuid, p_release text) returns jsonb language sql stable as $$ select null::jsonb $$;
    create function developer_dispatch_release_matches(p_approval uuid, p_release text) returns boolean language sql stable as
      $$ select a.developer_authority->>'releaseSha'=p_release from benchmark_native_spending_approvals a where a.id=p_approval $$;
    create function project_org_native_ready(p_task uuid) returns text language sql stable as $$ select null::text $$;
    create function project_org_native_condition(p_task uuid, p_deadlines boolean) returns text language sql stable as $$ select null::text $$;
    create function developer_standing_authorization(p_owner uuid, p_project uuid) returns uuid language sql stable as $$ select p_owner $$;
    create function project_call_abandoned(p_call uuid) returns boolean language sql stable as $$ select true $$;
    create function project_usage_metered(p_project uuid) returns boolean language sql stable as $$ select p_project is not null and p_project::text is distinct from current_setting('test.uncovered',true) $$;
    create function project_org_package_execution_required(p_project uuid) returns boolean language sql stable as $$ select coalesce(p_project::text=current_setting('test.trial',true),false) $$;`);
  for (const name of ['developer_issue_execution_grant', 'developer_lifecycle_continue', nextStep, ...packages, ...patched]) await client.query(predecessor(name));
  await client.query(claim('claim_mission_work_release(p_release text)')); 
  await client.query(claim('claim_mission_work_release_epoch(p_release text,p_epoch bigint,p_deployment text)', `
 and not exists(select 1 from agent_missions expired_mission where expired_mission.id=j0.mission_id and project_org_package_execution_required(expired_mission.project_id))`));
  await client.query(save());
}

before(async () => {
  cluster = await startCluster('run-without-record-');
  const admin = await cluster.connect();
  await admin.query('create database otherpredecessor');
  db = await cluster.connect();
  await install(db);
  await db.query(source(migration));
  const root = {version: 'ordinary-developer-v1', scopeHash: scope, limits: {cumulativeTokens: 1000}, binding};
  const plan = {...root, checkpoint: baseline, releaseSha: release, delivery: {kind: 'delivery-plan-v1'},
    deliveryAuthorization: {kind: 'delivery-authorization-v1', rootApprovalId: ids.plan, ordinal: 1, sequence: 1, maxDispatches: 4}};
  await db.query(`insert into work_projects(id,status,phase,organization_version,deadline,active_mission_id) values ('${ids.project}','running','development',1,now()+interval '30 days','${ids.mission}');
    insert into agent_missions(id,project_id,status,actual_tokens) values ('${ids.mission}','${ids.project}','running',0);
    insert into mission_assignments(id,mission_id,role,status) values ('${ids.task}','${ids.mission}','development','waiting_external');
    insert into agent_tasks(id,status,kind,external) values ('${ids.task}','dispatching','development','{}');
    insert into benchmark_budget_accounts(id,arm,developer_task_id,developer_project_id,spent_tokens) values ('${ids.account}','developer','${ids.task}','${ids.project}',0);`);
  for (const [id, previous, authority] of [[ids.root, null, root], [ids.plan, ids.root, plan]])
    await db.query(`insert into benchmark_native_spending_approvals(id,owner_id,actor_id,task_id,project_id,account_id,deadline,max_tokens,previous_developer_approval_id,developer_authority,created_at,protocol_digest,repository,model)
      values ($1,$2,gen_random_uuid(),$3,$4,$5,now()+interval '3 days',1000,$6,$7,now()-interval '3 hours',$8,'example/repository','example-model')`, [id, ids.owner, ids.task, ids.project, ids.account, previous, authority, hex('e', 64)]);
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

// The steps of a coding run as the platform takes them. A claimed dispatch carries its approval and its release.
const claimed = approval => db.query(`insert into project_events(project_id,event,data) values ('${ids.project}','developer_native_dispatch_claimed',$1);`, [{approvalId: approval, taskId: ids.task, releaseSha: release}])
  .then(() => db.query(`update agent_tasks set status='submitted',external=external||$1::jsonb where id=$2`, [{attempted: true, issueNumber: 7, developerApprovalId: approval, developerReleaseSha: release}, ids.task]));
const grant = (approval, run, attempt = 1) => value('select developer_issue_run_grant($1,$2,$3,$4,$5,$6)', [approval, ids.task, createHash('sha256').update(String(run)).digest('hex'), release, run, attempt]);
const granted = async (approval, run) => { await claimed(approval); return (await grant(approval, run)).grantId; };
const ended = (run, stop = 'infrastructure', continuable = true) => db.query(`update agent_tasks set status='blocked',external=external||$1::jsonb where id=$2`,
  [{receipt: {version: 1, run_id: Number(run), outcome: 'BLOCKED', ...(stop ? {stop, continuable, stopDetail: {kind: stop, phase: 'x', continuable}} : {})}}, ids.task]);
const note = (run, reason, attempt = 1) => value('select developer_checkpoint_evidence_store($1,$2,$3,$4,$5,null,null,null,$6,null,$7)', [ids.task, run, attempt, 'unavailable', release, 'workflow-artifact', reason]);
const kept = (run, checkpoint = null, over = {}) => {
  const content = JSON.stringify({taskId: ids.task, runId: run, completed: false, ...(checkpoint ? {wipCheckpoint: {checkpointSha: checkpoint}} : {wipFailure: 'refused'}), ...over});
  return value('select developer_checkpoint_evidence_store($1,$2,1,$3,$4,$5,$6,$7,$8,null,null)', [ids.task, run, 'stored', release, checkpoint, createHash('sha256').update(content).digest('hex'), content, 'workflow-artifact']);
};
const lost = approval => value('select developer_run_without_record($1)', [approval]);
const attested = () => value('select developer_first_run_baseline($1)', [ids.task]);
const facts = () => value('select developer_run_position($1)', [ids.task]);
const refusal = async cp => value('select developer_delivery_position_refusal($1::jsonb,$2::jsonb)', [JSON.stringify({binding: {taskId: ids.task, projectId: ids.project, scopeHash: scope},
  snapshot: {task: await value('select to_jsonb(t) from agent_tasks t where id=$1', [ids.task]), approval: await value(`select to_jsonb(a) from benchmark_native_spending_approvals a where a.task_id=$1
    and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=a.id)`, [ids.task])}, stable: {calls: {unsettled: await open()}}}), JSON.stringify(cp)]);
const step = async cp => { const p = await value('select developer_delivery_continuation_plan($1,$2,$3::jsonb)', [ids.task, release, JSON.stringify(cp)]); return p.eligible ? [p.reason, p.ordinal] : p.reason; };
const goOn = async cp => (await value('select developer_lifecycle_continue($1,$2,$3::jsonb)', [ids.task, release, JSON.stringify(cp)])).approvalId;
const open = () => value(`select count(*)::int from benchmark_budget_calls where state<>'settled'`);
// An open call of the task under this grant, linked in both records, and its settlement at the full reservation.
const reserved = async (grantId, tokens) => {
  const call = await value('insert into mission_calls(id,job_id,lease,reserved_tokens,status) values (gen_random_uuid(),$1,$2,$3,$4) returning id', [ids.task, grantId, tokens, 'reserved']);
  await db.query(`insert into benchmark_budget_calls(id,account_id,request_key,reserved_tokens,state,legacy_mission_call_id) values (gen_random_uuid(),$1,$2,$3,'reserved',$4)`, [ids.account, call, tokens, call]);
};
// Another coding task with an approval of its own. Its only run, number 601, left no record either.
const other = {task: uuid('c2'), approval: uuid('e9'), grant: uuid('f1')};
const noted = (task, run, attempt) => db.query(`insert into developer_checkpoint_evidence(task_id,run_id,run_attempt,status,release_sha,source,reason) values ($1,$2,$3,'unavailable',$4,'workflow-artifact','artifact_missing')`, [task, run, attempt, release]);
const stranger = () => db.query(`insert into agent_tasks(id,status,kind,external) values ('${other.task}','blocked','development','{}');
    insert into benchmark_native_spending_approvals(id,task_id,project_id,consumed_at,developer_authority) values ('${other.approval}','${other.task}','${ids.project}',now(),'{"version":"ordinary-developer-v1"}');
    insert into benchmark_execution_grants(id,mission_assignment_id,developer_approval_id) values ('${other.grant}','${other.task}','${other.approval}');
    insert into developer_granted_runs(approval_id,grant_id,task_id,run_id,run_attempt) values ('${other.approval}','${other.grant}','${other.task}','601',1);`).then(() => noted(other.task, '601', 1));
// The dispatch of this approval ended before any run received its grant, and that end is recorded.
const lostDispatch = async approval => { await claimed(approval); await db.query(`update agent_tasks set status='blocked',external=external||$1::jsonb where id=$2`, [{dispatchStop: {kind: 'infrastructure', continuable: true, phase: 'dispatch', approvalId: approval}}, ids.task]); };
const settle = () => db.query(`update mission_calls set status='completed',actual_tokens=reserved_tokens where status='reserved'; update benchmark_budget_calls set state='settled',actual_tokens=reserved_tokens where state='reserved'`);

test('the migration is one transaction, changes no data, keeps every right and changes nothing when it runs again', async () => {
  const sql = source(migration);
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.deepEqual(sql.match(/^\s*grant\s.*$/gim).map(line => line.match(/public\.(\w+)/)[1]).sort(), added);
  const before = await definitions(db);
  assert.deepEqual(before.map(row => row.name), [...changed, ...added].sort());
  for (const row of before) assert.deepEqual(row.config, [[...claims, look].includes(row.name) ? 'search_path=public' : 'search_path=public, pg_temp'], row.name);
  for (const row of before.filter(row => added.includes(row.name))) assert.deepEqual(row.acl.split(',').map(entry => entry.split('=')[0]).sort(), ['postgres', 'service_role'], row.name);
  await db.query(sql);
  assert.deepEqual(await definitions(db), before);
  assert.equal(await value('select count(*)::int from developer_granted_runs'), 0);
  assert.deepEqual(await value(`select array_agg(grantee::text) from information_schema.role_table_grants where table_name='developer_granted_runs' and grantee<>'postgres'`), null, 'no role reads or writes the table itself');
  assert.equal(await value(`select relrowsecurity from pg_class where oid='public.developer_granted_runs'::regclass`), true);
});

test('a predecessor that differs at a patched line, or that is missing, refuses the whole migration', async () => {
  const other = await cluster.connect('otherpredecessor');
  await install(other);
  // The first patch of the file and those after the store: nothing of the migration stays in any case.
  for (const [name, change] of [
    ['developer_first_run_baseline', body => body.replace(' or x.consumed_at is not null or x.revoked_at is not null', ' or x.revoked_at is not null or x.consumed_at is not null')],
    ['claim_mission_work_release_epoch', body => body.replace('when attempts<2 and', 'when attempts<3 and')],
    [pending, body => body.replace("and e.run_id=t.external->'receipt'->>'run_id')", "and t.external->'receipt'->>'run_id'=e.run_id)")],
    [look, body => body.replace('details=p_detail,external=p_external', 'external=p_external,details=p_detail')],
    [nextStep, body => body.replace('select a.owner_id,a.created_at,a.revoked_at from', 'select a.owner_id,a.revoked_at,a.created_at from')],
    [nextStep, body => body.replace("noted.hand_over is distinct from 'true'::jsonb", "coalesce(noted.hand_over,'false'::jsonb)<>'true'::jsonb")],
    ['project_org_revive_reviewed_package', body => body.replace("w.status='review'", "w.status in ('review')")],
    ['developer_delivery_state', body => body.replace("'status',w.status,", "'status',(w.status),")]]) {
    const current = await value('select pg_get_functiondef(p.oid) from pg_proc p where p.proname=$1', [name], other), drifted = change(current);
    assert.notEqual(drifted, current); await other.query(drifted);
    const before = await definitions(other);
    await assert.rejects(other.query(source(migration)), new RegExp('Unexpected predecessor of (?:public\\.)?' + name));
    await other.query('rollback');
    assert.deepEqual(await definitions(other), before);
    assert.equal(await value(`select to_regclass('public.developer_granted_runs')`, [], other), null);
    await other.query(current);
  }
  // Without the rule that settles the open call of a dead run the task would stop for ever, so that rule comes first.
  await other.query('drop function project_call_abandoned(uuid)');
  await assert.rejects(other.query(source(migration)), /The settlement of abandoned calls must be installed before this file/);
  await other.query('rollback');
  assert.equal(await value(`select to_regclass('public.developer_granted_runs')`, [], other), null);
});

test('a later migration that defines one of the changed functions again keeps the change', () => {
  for (const file of files.filter(file => file > migration)) for (const name of changed) {
    const later = definition(source(file), name);
    if (later) assert.match(later, claims.includes(name) ? /accepted-run/ : name === look ? /stopped-task/ : name === pending ? /developer_granted_runs/ : packages.includes(name) ? /developer_task_without_record/
      : name === nextStep ? /developer_native_dispatch_claimed[\s\S]*developer_task_without_record/ : /run-without-record/, `${file} replaces ${name}`);
  }
});

test('a grant names its workflow run in the same transaction, once and for ever', async () => {
  await within(async () => {
    await claimed(ids.plan);
    for (const [run, attempt] of [[null, 1], ['', 1], ['0', 1], ['12 ', 1], ['12', 0], ['12', null]]) await part(() => assert.rejects(grant(ids.plan, run, attempt), /must be named/));
    // Two runs can belong to one dispatch. When the first one ended without a grant and that end is recorded, the second one receives none either.
    await part(async () => {
      await db.query(`update agent_tasks set external=external||$1::jsonb where id=$2`, [{dispatchStop: {kind: 'infrastructure', phase: 'dispatch', approvalId: ids.plan}}, ids.task]);
      await part(() => assert.rejects(grant(ids.plan, '501'), /recorded as over/));
      await db.query(`update agent_tasks set external=jsonb_set(external,'{dispatchStop,approvalId}',to_jsonb('${ids.root}'::text)) where id=$1`, [ids.task]);
      assert.ok((await grant(ids.plan, '501')).grantId, 'the recorded end of an earlier dispatch says nothing about this one');
    });
    assert.equal(await value('select count(*)::int from benchmark_execution_grants'), 0, 'a run without a name receives nothing');
    const issued = await grant(ids.plan, '501');
    assert.deepEqual(await value(`select to_jsonb(r)-'created_at' from developer_granted_runs r`), {approval_id: ids.plan, grant_id: issued.grantId, task_id: ids.task, run_id: '501', run_attempt: 1});
    await part(() => assert.rejects(grant(ids.plan, '502'), /unavailable/));
    for (const change of [`update developer_granted_runs set run_id='9'`, 'delete from developer_granted_runs', 'truncate developer_granted_runs']) await part(() => assert.rejects(db.query(change), /never changed/));
    assert.deepEqual((await facts()).latest, {approvalId: ids.plan, grantId: issued.grantId, runId: '501', runAttempt: 1, recorded: false, withoutRecord: false, startCheckpoint: baseline});
  });
});

test('only the recorded evidence of a run makes it one without a record, whatever the reason of its note', async () => {
  await within(async () => {
    await granted(ids.plan, '501');
    const state = async () => [await lost(ids.plan), (await facts()).latest.recorded];
    assert.deepEqual(await state(), [null, false], 'a run that still works');
    await ended('501');
    assert.deepEqual(await state(), [null, false], 'an ended run about which nothing is recorded');
    // A note is final: the service never looks at that run again. A reason that stayed outside would stop the task for ever.
    for (const reason of ['artifact_missing', 'artifact_expired', 'artifact_ambiguous', 'artifacts_ambiguous', 'run_untrusted', 'diagnostics_rejected', 'diagnostics_completed', 'checkpoint_rejected', 'any_other_reason'])
      assert.deepEqual(await part(async () => { await note('501', reason); return state(); }), ['501', true], reason);
    assert.deepEqual(await part(async () => { await kept('501'); return state(); }), ['501', true], 'diagnostics without a checkpoint');
    assert.deepEqual(await part(async () => { await kept('501', saved); return state(); }), [null, true], 'a stored record');
    assert.deepEqual(await part(async () => { await note('501', 'artifact_missing', 2); return state(); }), ['501', true], 'a later attempt of the same run can hold no grant of its own');
    assert.deepEqual(await part(async () => { await kept('501', saved); await note('501', 'artifact_missing', 2); return state(); }), [null, true], 'and it never hides the record of the granted attempt');
    assert.deepEqual(await part(async () => { await note('501', 'artifact_missing'); await kept('501', saved); return state(); }), [null, true], 'a record that was found later');
  });
  await within(async () => {
    await claimed(ids.plan); await grant(ids.plan, '501', 2); await ended('501');
    await note('501', 'artifact_missing', 1);
    assert.equal(await lost(ids.plan), null, 'an earlier attempt says nothing about the granted one');
  });
});

test('the facts of a run come from its own task, its own attempt and the newest grant, whoever asks', async () => {
  // The service calls these functions with rights of its own, and none on the table behind them.
  const asService = async ask => { await db.query('set local role service_role'); const answer = await ask(); await db.query('reset role'); return answer; };
  const known = async () => { const {latest, withoutRecord} = await facts(); return [await lost(ids.plan), latest.approvalId, latest.runId, latest.runAttempt, latest.recorded, latest.withoutRecord, withoutRecord.map(row => row.runId)]; };
  await within(async () => {
    await claimed(ids.plan);
    await part(() => assert.rejects(asService(() => db.query('select * from developer_granted_runs')), /permission denied/));
    const first = await asService(() => grant(ids.plan, '501', 2)); await ended('501');
    await stranger(); await noted(other.task, '501', 2); await noted(ids.task, '501', 1);
    assert.deepEqual(await asService(known), [null, ids.plan, '501', 2, false, false, []], 'the end of another task and of an earlier attempt says nothing about this run');
    await note('501', 'artifact_missing', 2);
    const dead = ['501', ids.plan, '501', 2, true, true, ['501']];
    assert.deepEqual(await asService(known), dead);
    assert.deepEqual(await value('select developer_run_position($1)', [ids.mission]), null, 'a task without Developer authority');
    assert.deepEqual((await value('select developer_run_position($1)', [other.task])).withoutRecord, [{approvalId: other.approval, runId: '601', runAttempt: 1}], 'another task names its own runs only');
    // While the next dispatch waits for its grant, the dead run is still the latest one.
    const second = await goOn(baseline); await claimed(second);
    assert.deepEqual(await known(), dead);
    // The same run and attempt never receives a second grant, and the refusal uses nothing up.
    await part(() => assert.rejects(grant(second, '501', 2), /duplicate key/));
    assert.deepEqual([await value('select consumed_at from benchmark_native_spending_approvals where id=$1', [second]), await value('select array_agg(id) from benchmark_execution_grants where mission_assignment_id=$1', [ids.task])], [null, [first.grantId]]);
    // A host from before this knowledge takes its grant without naming its run: nothing is known about the latest run then.
    const unnamed = await value('select developer_issue_execution_grant($1,$2,$3,$4)', [second, ids.task, hex('f', 64), release]);
    assert.deepEqual((await facts()).latest, {approvalId: second, grantId: unnamed.grantId, runId: null, runAttempt: null, recorded: false, withoutRecord: false, startCheckpoint: baseline});
  });
});

test('what a run left is asked for until it is recorded for the attempt that received the grant', async () => {
  const asked = async () => (await value('select developer_checkpoint_evidence_pending(20)')).map(row => row.runId);
  await within(async () => {
    await claimed(ids.plan); await grant(ids.plan, '501', 2); await ended('501'); await stranger();
    assert.deepEqual(await asked(), ['501']);
    await note('501', 'artifact_missing', 1);
    assert.deepEqual(await asked(), ['501'], 'an earlier attempt of the run that was started again');
    assert.deepEqual(await part(async () => { await note('501', 'artifact_missing', 2); return [await asked(), await lost(ids.plan), await attested()]; }), [[], '501', baseline]);
    assert.deepEqual(await part(async () => { await note('501', 'artifact_missing', 3); return asked(); }), [], 'a later attempt without a grant');
    // A run that named no attempt, because its host did not know how, keeps the earlier rule: any record of it is enough.
    await ended('601'); await noted(ids.task, '601', 1);
    assert.deepEqual(await asked(), []);
  });
});

test('the record of a run whose workflow failed after the native work was completed is stored like any other', async () => {
  await within(async () => {
    await granted(ids.plan, '501'); await ended('501');
    assert.equal((await part(async () => { await kept('501', saved, {completed: true}); return facts(); })).latest.withoutRecord, false);
    for (const [label, over] of [['another task', {taskId: ids.mission}], ['another run', {runId: '502'}], ['no word about its completion', {completed: null}]])
      await part(() => assert.rejects(kept('501', saved, over), undefined, label));
    // Half a character, cut by a length limit, is stored byte for byte. An identity is never read through a replacement.
    await part(async () => { await kept('501', saved, {failure: 'cut \ud83d', note: '\udc00 and \u0000'}); assert.match(await value(`select content from developer_checkpoint_evidence where run_id='501'`), /cut \\ud83d.*\\udc00 and \\u0000/); });
    await part(() => assert.rejects(kept('501', saved, {taskId: ids.task + '\ud83d'})));
  });
});

test('after a killed first run the baseline is attested again and the same plan goes on, twice in a row', async () => {
  await within(async () => {
    const drafted = `update agent_tasks set external=external||'{"prUrl":"https://example.invalid/pull/9","prNumber":9}'`;
    assert.deepEqual([await attested(), await part(async () => { await db.query(drafted); return attested(); })], [baseline, null], 'before any run a recorded draft voids the baseline');
    const first = await granted(ids.plan, '501');
    assert.equal(await attested(), null, 'a granted run voids the baseline');
    await reserved(first, 60);
    await ended('501');
    assert.equal(await step(baseline), 'calls_unsettled');
    await note('501', 'artifact_missing');
    assert.deepEqual(await attested(), baseline);
    assert.equal(await step(baseline), 'calls_unsettled', 'the open call still waits');
    await settle();
    assert.deepEqual([await refusal(baseline), await step(baseline)], [null, ['infrastructure', 2]]);
    assert.equal(await step({...baseline, checkpointSha: saved}), 'checkpoint_mismatch', 'no other commit');
    assert.equal(await part(async () => { await ended('502'); return step(baseline); }), 'checkpoint_mismatch', 'the receipt names another run');
    assert.equal(await part(async () => { await db.query(`insert into benchmark_execution_grants(mission_assignment_id) values ('${ids.task}')`); return step(baseline); }), 'checkpoint_mismatch', 'the baseline is no longer attested');
    assert.equal(await part(async () => { await ended('501', null); return step(baseline); }), 'stop_reason_unknown', 'an untyped stop needs a new decision');
    assert.equal(await part(async () => { await ended('501', null); return refusal(baseline); }), null, 'and its position is the baseline');
    assert.equal(await part(async () => { await kept('501', saved); return attested(); }), null, 'a record that was found voids the baseline again');
    // The draft that the dead run opened is only a leftover.
    assert.deepEqual(await part(async () => { await db.query(drafted); return [await attested(), await step(baseline)]; }), [baseline, ['infrastructure', 2]]);
    for (const [label, change] of [
      ['a used approval without a grant', `update benchmark_native_spending_approvals set consumed_at=now() where id='${ids.root}'`],
      ['a grant of the task that belongs to no approval', `insert into benchmark_execution_grants(mission_assignment_id) values ('${ids.task}')`],
      ['a grant of the account that belongs to no approval', `insert into benchmark_execution_grants(account_id) values ('${ids.account}')`],
      ['a reservation of the account without a call of the task', `insert into benchmark_budget_calls(id,account_id,state) values (gen_random_uuid(),'${ids.account}','settled')`],
      ['a call of the task under no grant', `insert into mission_calls(id,job_id,lease) values (gen_random_uuid(),'${ids.task}',gen_random_uuid())`],
      ['a call of the task without a grant', `insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`],
    ]) assert.equal(await part(async () => { await db.query(change); return attested(); }), null, label);
    // The run of another task excuses nothing here, although it left no record either.
    await part(async () => {
      await stranger(); assert.deepEqual(await attested(), baseline);
      for (const [label, change] of [['a grant of the account that went to another task', `update benchmark_execution_grants set account_id='${ids.account}' where id='${other.grant}'`],
        ['a call of the task under the grant of another one', `insert into mission_calls(id,job_id,lease) values (gen_random_uuid(),'${ids.task}','${other.grant}')`]])
        assert.equal(await part(async () => { await db.query(change); return attested(); }), null, label);
    });
    const second = await goOn(baseline);
    for (const [label, change] of [['a used approval whose run is not known', 'consumed_at=now()'], ['a revoked approval', 'revoked_at=now()'], ['an approval of a trial', 'trial_id=gen_random_uuid()'],
      ['an approval that starts from another commit', `developer_authority=jsonb_set(developer_authority,'{checkpoint,checkpointSha}','"${saved}"')`]])
      assert.equal(await part(async () => { await db.query(`update benchmark_native_spending_approvals set ${change} where id=$1`, [second]); return attested(); }), null, label);
    // The dispatch after the dead run is lost. The receipt still names the dead run, and the same plan goes on.
    assert.deepEqual(await part(async () => { await lostDispatch(second); return [await attested(), await step(baseline)]; }), [baseline, ['lost_dispatch', 3]]);
    await granted(second, '502'); await ended('502');
    assert.equal(await attested(), null, 'the second run is not recorded yet');
    await note('502', 'artifact_missing');
    assert.deepEqual([await attested(), await step(baseline)], [baseline, ['infrastructure', 3]]);
    assert.deepEqual((await facts()).withoutRecord.map(row => row.runId), ['502', '501']);
  });
});

test('after a killed later run the position is exactly the checkpoint that run started from', async () => {
  await within(async () => {
    const first = await granted(ids.plan, '501');
    await ended('501'); await kept('501', saved);
    const record = {version: 2, taskId: ids.task, projectId: ids.project, scopeHash: scope, checkpointSha: saved, runId: '501', approvalId: ids.plan, grantId: first};
    assert.deepEqual([await refusal(record), await step(record)], [null, ['infrastructure', 2]], 'the record of the first run is its own position, as before');
    assert.deepEqual([await refusal({...record, grantId: other.grant}), await step({...record, grantId: other.grant})], ['checkpoint_not_latest_run', 'checkpoint_mismatch'], 'a record under another grant');
    const second = await goOn(record);
    await granted(second, '502'); await ended('502');
    assert.equal(await refusal(record), 'receipt_mismatch', 'the run is not recorded yet');
    await note('502', 'artifact_missing');
    assert.deepEqual([await refusal(record), await step(record)], [null, ['infrastructure', 3]]);
    for (const other of [{...record, checkpointSha: base}, {...record, runId: '502', approvalId: second}, {...record, note: 'x'}, baseline]) {
      assert.equal(await step(other), 'checkpoint_mismatch'); assert.notEqual(await refusal(other), null); }
    assert.equal(await attested(), null, 'a task with a record never returns to the baseline');
    assert.equal(await part(async () => { await db.query(`update agent_tasks set external=jsonb_set(external,'{receipt,outcome}','"READY"')`); return refusal(record); }), 'receipt_mismatch', 'a finished run has no such position');
    assert.deepEqual(await part(async () => { await ended('777'); return [await refusal(record), await step(record)]; }), ['receipt_mismatch', 'checkpoint_mismatch'], 'the receipt names another run');
    const third = await goOn(record);
    assert.deepEqual(await value(`select developer_authority->'checkpoint' from benchmark_native_spending_approvals where id=$1`, [third]), record);
    assert.deepEqual(await part(async () => { await lostDispatch(third); return [await refusal(record), await step(record)]; }), [null, ['lost_dispatch', 4]], 'a killed run and then a lost dispatch');
    await granted(third, '503'); await ended('503'); await note('503', 'artifact_expired');
    assert.deepEqual([await refusal(record), await step(record)], [null, ['infrastructure', 4]], 'two killed runs in a row');
    const facing = await facts();
    assert.deepEqual([facing.latest.runId, facing.latest.withoutRecord, facing.latest.startCheckpoint, facing.withoutRecord.map(row => row.runId)], ['503', true, record, ['503', '502']]);
  });
});

// The project of the task is one whose usage is a limit (project_usage_metered).
const uncovered = () => db.query(`set local test.uncovered='${ids.project}'`);

test('in a covered project, a worker that lost its look at a coding task does not fail the assignment', async () => {
  const [accepted, first, second, young, bare, manager] = ['c5', 'c6', 'c7', 'c8', 'c9', 'ca'].map(uuid), all = [accepted, first, second, young, bare, manager];
  const looked = async run => {
    for (const [id, role, attempts, until, status] of [[accepted, 'development', 2, '-1 minute', 'submitted'], [first, 'development', 1, '-1 minute', 'dispatching'], [second, 'development', 2, '-1 minute', 'dispatching'],
      [young, 'development', 2, '5 minutes', 'submitted'], [bare, 'development', 2, '-1 minute', null], [manager, 'assess', 2, '-1 minute', 'submitted']]) {
      await db.query(`insert into mission_assignments(id,mission_id,role,status,attempts,lease,lease_until) values ($1,'${ids.mission}',$2,'running',$3,gen_random_uuid(),now()+$4::interval)`, [id, role, attempts, until]);
      if (status) await db.query(`insert into agent_tasks(id,status,kind,external) values ($1,$2,'development','{}')`, [id, status]);
    }
    await run();
    const rows = new Map((await db.query('select id,status,attempts,lease is null free from mission_assignments where id=any($1)', [all])).rows.map(row => [row.id, [row.status, row.attempts, row.free]]));
    return all.map(id => rows.get(id));
  };
  const working = ['running', 2, false], failed = ['failed', 2, true], waits = attempts => ['waiting_external', attempts, true];
  const usual = [waits(2), ['queued', 1, true], failed, working, failed, failed], earlier = [failed, ['queued', 1, true], failed, working, failed, failed];
  const project = status => db.query('update work_projects set status=$1', [status]), mission = status => db.query('update agent_missions set status=$1', [status]);
  for (const [epoch, run] of [[false, () => value(`select claim_mission_work_release('release')`)], [true, () => value(`select claim_mission_work_release_epoch('release',1,'deployment')`)]]) {
    const claims = (expected, why, ...steps) => within(async () => { for (const change of steps) await change(); assert.deepEqual(await looked(run), expected, why); });
    await claims(usual, 'only the assignment whose run was accepted waits again; every other expired lease keeps its rule');
    // Nothing can be saved while the project stands still and its mission runs on. That is no failure of the assignment.
    for (const status of ['awaiting_input', 'awaiting_approval', 'paused', 'blocked', 'stopped', 'completed', 'failed'])
      await claims([waits(2), waits(1), waits(2), working, failed, failed], 'the assignment of a coding task waits; one without a task and one of a manager keep their rule: ' + status, () => project(status));
    for (const status of ['blocked', 'stopped', 'completed']) await claims(usual, 'a mission that has ended as well keeps the rule: ' + status, () => project('blocked'), () => mission(status));
    await claims(usual, 'another project that stands still', () => db.query(`insert into work_projects(id,status,organization_version) values ('${uuid('a2')}','blocked',1)`));
    // Every other project keeps the earlier rule, and so does a mission without a project.
    for (const status of ['running', 'blocked']) await claims(earlier, 'a project that is not covered: ' + status, uncovered, () => project(status));
    await claims(earlier, 'a mission without a project', () => db.query('update agent_missions set project_id=null'));
    // Nothing repeats an assignment of a project whose package execution is authorized one by one.
    if (epoch) await claims([failed, ['failed', 1, true], failed, working, failed, failed], 'a trial of a provider', uncovered, () => db.query(`set local test.trial='${ids.project}'`), () => project('blocked'));
  }
});

// The package of the task in its first attempt: the task stopped a moment ago, and the package has the given status.
const pack = uuid('a7');
const commissioned = status => db.query(`update agent_missions set project_kind='development' where id='${ids.mission}'; update agent_tasks set status='blocked',updated_at=now() where id='${ids.task}';
  insert into project_work_packages(id,project_id,status) values ('${pack}','${ids.project}','${status}'); insert into project_work_package_attempts(package_id,attempt,mission_id) values ('${pack}',1,'${ids.mission}');`);

test('the time after which the manager decides counts from the dispatch of the newest approval', async () => {
  const owed = () => value(`select ${nextStep}($1)`, [ids.project]);
  const refused = {reason: 'plan_input_invalid', handOver: true};
  const failed = (hours, data = {}) => db.query(`insert into project_events(project_id,event,data,created_at) values ($1,'lifecycle_proposal_impediment',$2,now()-make_interval(hours=>$3))`, [ids.project, {taskId: ids.task, reason: 'proposal_failed', retryAfterSeconds: 900, ...data}, hours]);
  const ran = (task = ids.task) => db.query('insert into benchmark_execution_grants(mission_assignment_id) values ($1)', [task]);
  // A run that was dispatched five hours ago, died and left nothing.
  const died = async run => {
    await claimed(ids.plan); await db.query(`update project_events set created_at=now()-interval '5 hours' where event='developer_native_dispatch_claimed'`);
    await grant(ids.plan, run); await ended(run); await note(run, 'diagnostics_missing');
    await db.query('update agent_tasks set updated_at=now() where id=$1', [ids.task]);
  };
  const dispatched = (hours, approval = ids.plan, project = ids.project) => db.query(`insert into project_events(project_id,event,data,created_at) values ($1,'developer_native_dispatch_claimed',$2,now()-make_interval(hours=>$3))`, [project, {approvalId: approval, taskId: ids.task, releaseSha: release}, hours]);
  await within(async () => {
    // The approval is thirty hours old, its task stopped a moment ago and its package still runs.
    await db.query(`update benchmark_native_spending_approvals set created_at=now()-case when id='${ids.plan}' then interval '30 hours' else interval '40 hours' end`);
    await commissioned('running');
    assert.equal(await owed(), true, 'nothing failed yet');
    const cases = [
      ['failures of nine hours before any dispatch', [[failed, 9]], false],
      ['a dispatch since those failures', [[failed, 9], [failed, 7], [dispatched, 5]], true],
      ['a dispatch since the hand-over', [[ran], [failed, 7, refused], [dispatched, 5]], true],
      ['a dispatch before those failures', [[dispatched, 10], [failed, 9], [failed, 1]], false],
      ['a dispatch before the hand-over', [[ran], [dispatched, 5], [failed, 1, refused]], false],
      // Another attempt of a task without saved work starts from the same commit and gets the same answer.
      ['the hand-over of a task that ran', [[ran], [failed, 1, refused]], false],
      ['the hand-over of a task that never ran', [[failed, 1, refused]], true],
      ['the hand-over of a task whose dispatches were all lost', [[dispatched, 5], [failed, 1, refused]], true],
      ['the hand-over of a task that never ran while another one ran', [[ran, uuid('c9')], [failed, 1, refused]], true],
      ['the hand-over of a task whose run left no record', [[died, '501'], [failed, 1, refused]], true],
      ['the hand-over of a task with another run that is not known to have left none', [[died, '501'], [ran], [failed, 1, refused]], false],
      ['the hand-over of a task that never ran where usage is a limit', [[uncovered], [failed, 1, refused]], false],
      ['eight hours of the same answer', [[failed, 9, refused], [failed, 1, refused]], false],
      ['failures on both sides of a dispatch count from it', [[failed, 20], [dispatched, 10], [failed, 7], [failed, 1]], true],
      ['a dispatch of the approval before it', [[failed, 9], [dispatched, 5, ids.root]], false],
      ['a dispatch in another project', [[failed, 9], [dispatched, 5, ids.plan, uuid('a9')]], false],
    ];
    for (const [what, events, expected] of cases) await part(async () => {
      for (const [event, ...args] of events) await event(...args);
      assert.equal(await owed(), expected, what);
    });
  });
});

test('an attempt that was sent back without any saved work goes on when its plan can be made', async () => {
  // What the state reads besides the fixture, without anything in it.
  const planned = async () => (await value('select developer_delivery_state($1)', [ids.task])).organization.package.status;
  const revived = async () => { await value('select project_org_revive_reviewed_package($1)', [ids.mission]); return value('select status from project_work_packages where id=$1', [pack]); };
  const ran = task => db.query('insert into benchmark_execution_grants(mission_assignment_id) values ($1)', [task]);
  await within(async () => {
    await db.query(`create table project_worker_admissions(contract_id uuid); create table benchmark_dollar_exposures(account_id uuid,exposure_microusd numeric); create table project_organization_decisions(id uuid,project_id uuid,node_id uuid,created_at timestamptz);
      create table project_execution_windows(id uuid,project_id uuid,decision_id uuid,release_sha text,authorized_at timestamptz,prior_cutoff timestamptz);
      create function developer_delivery_node_used(p uuid) returns bigint language sql as 'select 0::bigint'; create function developer_delivery_contract_used(p uuid) returns bigint language sql as 'select 0::bigint';
      create function developer_delivery_organization_exposure(p uuid) returns numeric language sql as 'select 0::numeric'; create function project_package_usage(p uuid) returns jsonb language sql as $$ select '{"tokens":0,"cost":0}'::jsonb $$;`);
    for (const [status, unused, used] of [['running', ['running', 'running'], ['running', 'running']], ['review', ['review', 'running'], ['review', 'running']], ['rejected', ['review', 'running'], ['rejected', 'rejected']],
      ['repair', ['repair', 'repair'], ['repair', 'repair']], ['queued', ['queued', 'queued'], ['queued', 'queued']], ['accepted', ['accepted', 'accepted'], ['accepted', 'accepted']]]) await part(async () => {
      await commissioned(status);
      assert.deepEqual([await planned(), await part(revived)], unused, status + ' and no coding run');
      await part(async () => { await uncovered(); assert.deepEqual([await planned(), await revived()], used, status + ' and no coding run where usage is a limit'); });
      await part(async () => {
        await db.query(`insert into agent_missions(id,project_id,status,project_kind) values ('${uuid('b9')}','${ids.project}','completed','development'); insert into mission_assignments(id,mission_id,role,status) values ('${uuid('c9')}','${uuid('b9')}','development','completed')`);
        await ran(uuid('c9')); assert.deepEqual([await planned(), await revived()], unused, status + ' and a coding run of another task');
      });
      await part(async () => {
        await claimed(ids.plan); await grant(ids.plan, '501'); await ended('501');
        assert.deepEqual([await planned(), await part(revived)], used, status + ' and a coding run nothing is recorded about yet');
        await part(async () => { await note('501', 'diagnostics_missing'); assert.deepEqual([await planned(), await revived()], unused, status + ' and a coding run without a record'); });
        await kept('501', saved);
        assert.deepEqual([await planned(), await revived()], used, status + ' and a coding run that left its work: what was sent back then is decided by its manager');
      });
      await ran(ids.task);
      assert.deepEqual([await planned(), await revived()], used, status + ' and a coding run that named no workflow run');
    });
    await commissioned('rejected');
    await part(async () => {
      await db.query(`insert into project_work_package_attempts(package_id,attempt,mission_id) values ('${pack}',2,'${uuid('b2')}')`);
      assert.equal(await revived(), 'rejected', 'a later attempt exists');
    });
    await db.query(`update mission_assignments set role='work' where id='${ids.task}'`);
    assert.equal(await revived(), 'rejected', 'the attempt has no coding task');
  });
});

test('in a covered project, a save that comes late never reopens a coding task that stopped or finished since it was read', async () => {
  const saved = (status, external) => value(`select ${look}($1,gen_random_uuid(),$2,'No receipt yet',$3::jsonb)`, [ids.task, status, JSON.stringify(external)]);
  const row = () => value('select to_jsonb(t) from agent_tasks t where id=$1', [ids.task]);
  await within(async () => {
    await claimed(ids.plan);
    const read = (await row()).external;
    for (const status of ['submitted', 'dispatching']) assert.deepEqual((({status, details, external}) => [status, details, external])(await part(() => saved(status, {...read, seen: true}))), [status, 'No receipt yet', {...read, seen: true}], 'the look at a task that still waits is saved');
    for (const [status, kept] of [['blocked', {dispatchStop: {kind: 'infrastructure', phase: 'dispatch', approvalId: ids.plan}}], ['blocked', {receipt: {run_id: 501, outcome: 'BLOCKED'}}], ['ready', {receipt: {run_id: 501, outcome: 'READY'}}]]) await part(async () => {
      await db.query(`update agent_tasks set status=$1,details='recorded',external=external||$2::jsonb where id=$3`, [status, kept, ids.task]);
      const recorded = await row();
      for (const late of ['submitted', 'dispatching']) {
        assert.deepEqual(await saved(late, read), recorded, 'the worker goes on with what is recorded'); assert.deepEqual(await row(), recorded);
        assert.deepEqual((({status, details, external}) => [status, details, external])(await part(async () => { await uncovered(); return saved(late, read); })), [late, 'No receipt yet', read], 'every other project keeps its earlier rule');
      }
      // What the worker read itself about the end of the run is still saved, and the older checks still speak first.
      assert.equal((await part(() => saved('blocked', {...read, receipt: {run_id: 502, outcome: 'BLOCKED'}}))).external.receipt.run_id, 502);
      await part(() => assert.rejects(saved('submitted', {...read, issueNumber: 8}), /Accepted issue identity is immutable/));
    });
    // A run of the dispatch ended without a grant. Its end is recorded unless another run of that dispatch has received the grant since.
    const over = approvalId => ({...read, receipt: {run_id: 501, outcome: 'BLOCKED'}, dispatchStop: {kind: 'infrastructure', phase: 'dispatch', approvalId}});
    assert.equal((await part(() => saved('blocked', over(ids.plan)))).status, 'blocked');
    await grant(ids.plan, '502');
    const working = await row();
    assert.deepEqual([await saved('blocked', over(ids.plan)), await row()], [working, working], 'the task still waits for the run that holds the grant');
    assert.equal((await part(async () => { await uncovered(); return saved('blocked', over(ids.plan)); })).status, 'blocked', 'every other project keeps its earlier rule');
    assert.equal((await part(() => saved('blocked', over(ids.root)))).status, 'blocked');
    await db.query(`update agent_tasks set external=$1 where id=$2`, [over(ids.plan), ids.task]);
    assert.equal((await saved('blocked', {...over(ids.plan), receipt: {run_id: 502, outcome: 'BLOCKED'}})).external.receipt.run_id, 502, 'the result of that run is saved whatever an older record says');
  });
});
