import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';
import {definition, dispatchRecovery, files, newestFile, source} from './helpers/migration-source.mjs';

// A development task for which nothing was ever granted has no checkpoint of its own. Its first delivery plan starts
// from the commit its first run starts from (developer_first_run_baseline); the plan's position and continuation
// rules accept exactly that baseline and, without a granted run, nothing else; an organization task stays prepared
// while the newest approval of its delegated chain is live and none of the chain is revoked; and an approval decided
// from the baseline is claimed only while the baseline is attested and the organization is ready
// (project_org_native_ready). The plan itself is decided without reading the two deadlines its decision moves
// (project_org_native_condition). The functions are loaded exactly as the migrations define them (the newest
// definition wins) into an isolated PostgreSQL with production's column lists. Synthetic rows only; no real identifiers.
const uuid = tail => '20000000-0000-4000-8000-0000000000' + tail;
const ids = {project: uuid('a1'), other: uuid('a2'), mission: uuid('b1'), task: uuid('c1'), foreign: uuid('c9'), account: uuid('d1'),
  root: uuid('e1'), plan: uuid('e2'), next: uuid('e3'), foreignApproval: uuid('e9'), node: uuid('f1'), manager: uuid('f2'), sibling: uuid('f3'),
  worker: uuid('f4'), workPackage: uuid('f5'), contract: uuid('f6'), run: uuid('f7'), owner: uuid('f8'), grant: uuid('f9')};
const hex = (c, n) => c.repeat(n), scope = hex('a', 64), base = hex('b', 40), baseline = hex('9', 40), release = hex('c', 40), moved = hex('d', 40);
const baselineOf = (over = {}) => ({kind: 'first-run-baseline', version: 1, taskId: ids.task, projectId: ids.project, scopeHash: scope, checkpointSha: base, runId: '', ...over});
const binding = {projectId: ids.project, baseSha: base, baselineSha: baseline};
// The read functions the first migration creates, in the order it creates them, with their argument types.
const signatures = {developer_first_run_baseline: 'uuid', project_org_native_condition: 'uuid,boolean', project_org_native_ready: 'uuid'};
const created = Object.keys(signatures);
const predecessors = ['developer_claim_dispatch_without_task4a_guard', 'developer_delivery_continuation_plan', 'developer_delivery_position_refusal',
  'project_org_prepare_native_hierarchy', 'recover_project_development_dispatch'];
const functions = [...created, ...predecessors].sort();
const recoverySource = dispatchRecovery();

test('the baseline, the readiness predicate and the three patches come in one re-runnable migration that grants only its three read functions', () => {
  const sql = source(newestFile('developer_first_run_baseline'));
  for (const name of created) assert.equal(newestFile(name), newestFile('developer_first_run_baseline'), name);
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  for (const name of created) assert.ok(sql.includes(`revoke all on function public.${name}(${signatures[name]}) from public,anon,authenticated;`), name);
  assert.deepEqual(sql.match(/^\s*grant\s.*$/gim), created.map(name => `grant execute on function public.${name}(${signatures[name]}) to service_role;`));
  assert.doesNotMatch(sql, /^\s*(insert|update|delete|alter|drop|truncate)\b/im, 'no data and no other object changes');
  assert.match(sql, /first-run-delivery-chain-leaf/, 'the patched hierarchy carries its idempotence marker');
  assert.match(sql, /first-run-claim-attested/, 'the patched claim carries its idempotence marker');
  assert.match(sql, /first-run-preparation-wait/, 'the patched recovery carries its idempotence marker');
});

// What a task holds once a run of it was attempted, submitted or reported. The upkeep and the database each keep the
// list; a marker only one of them knows would leave a task unplanned, or planned and refused for ever.
const listed = (text, pattern) => text.match(pattern)[1].match(/'[^']+'/g).map(marker => marker.slice(1, -1)).sort();
const runMarkers = listed(source(newestFile('developer_first_run_baseline')), /and not t\.external \?\| array\[([^\]]+)\]/);
test('the upkeep and the database know the same markers of a task that ran', () => {
  assert.deepEqual(listed(readFileSync('lib/projects/delivery-upkeep.ts', 'utf8'), /^const RUN_MARKERS=\[([^\]]+)\]/m), runMarkers);
  assert.ok(runMarkers.length > 10);
});

test('the first-run rules of the position and continuation functions are re-runnable and grant nothing', () => {
  for (const [name, signature] of [['developer_delivery_position_refusal', 'jsonb,jsonb'], ['developer_delivery_continuation_plan', 'uuid,text,jsonb']]) {
    const sql = source(newestFile(name));
    assert.ok(definition(sql, name).includes("'first-run-baseline'"), name);
    assert.ok(sql.includes(`revoke all on function public.${name}(${signature}) from public,anon,authenticated;`), name);
    assert.doesNotMatch(sql, /^\s*grant\s/im, name);
    assert.doesNotMatch(sql, /^\s*(insert|update|delete|alter|drop|truncate)\b/im, name);
  }
});

let cluster, db, first, plan, hierarchyAnchor, claimSource, accessBefore;
const value = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
// Every check runs in its own transaction and is rolled back; a part of a check runs in a savepoint that is rolled back.
const within = async (setup, check) => {
  await db.query('begin');
  try { if (setup) await db.query(setup); return await check(); } finally { await db.query('rollback'); }
};
let parts = 0;
const part = async (setup, check) => {
  const name = `part${++parts}`;
  await db.query(`savepoint ${name}`);
  try { if (setup) await db.query(setup); return await check(); } finally { await db.query(`rollback to savepoint ${name}`); }
};
// What must survive a replacement or a text patch of a function, and what a second run must leave identical.
const access = async (client, names) => (await client.query(`select p.proname, coalesce(array_to_string(p.proacl,','),'') acl, p.prosecdef, p.provolatile, p.proconfig,
    pg_get_userbyid(p.proowner) owner from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1) order by 1`, [names])).rows;
const definitions = async client => (await client.query(`select p.proname, md5(pg_get_functiondef(p.oid)) md5 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=any($1) order by 1`, [functions])).rows;

// The tables, the collaborators the functions call, and the predecessors the migrations replace or patch, with the
// configuration and access production gives them.
const install = async (client, {hierarchyBody, claim, recovery = recoverySource}) => {
  await client.query('create role anon nologin; create role authenticated nologin; create role service_role nologin;').catch(() => {});
  await client.query(readFileSync('tests/fixtures/first-run-delivery-plan-schema.sql', 'utf8'));
  // The stored delivery lineage, as in production; the platform maxima as the migrations define them.
  await client.query(`create function public.developer_delivery_lineage(p_approval uuid) returns jsonb language sql stable as
    $$ select developer_authority->'deliveryAuthorization' from benchmark_native_spending_approvals where id=p_approval $$;`);
  await client.query(definition(source(newestFile('developer_delivery_platform')), 'developer_delivery_platform'));
  // The dependency rule of the organization, as its migration defines it.
  const dependencies = files.map(file => source(file).match(/^create function project_org_dependencies_ready\(p_node uuid\)[\s\S]*?^\$\$;/m)).filter(Boolean);
  assert.equal(dependencies.length, 1, 'project_org_dependencies_ready is defined by one migration');
  await client.query(dependencies[0][0]);
  // What the claim and the continuation read besides the rules under test: the bound release, the task binding, and
  // a capacity that is guaranteed for the newest approval of the task.
  await client.query(`create function public.developer_dispatch_release_matches(p_approval uuid, p_release text) returns boolean language sql stable as
      $$ select coalesce((select not a.developer_authority ? 'releaseSha' or a.developer_authority->>'releaseSha'=p_release
          from benchmark_native_spending_approvals a where a.id=p_approval),false) $$;
    create function public.developer_task_binding(p_owner uuid, p_task uuid) returns jsonb language sql stable as
      $$ select jsonb_build_object('binding',(select a.developer_authority->'binding' from benchmark_native_spending_approvals a
            where a.task_id=p_task and a.previous_developer_approval_id is null limit 1),
          'project',jsonb_strip_nulls(jsonb_build_object('status',p.status,'completion_contract',p.completion_contract)),
          'mission',jsonb_build_object('status',m.status))
         from mission_assignments j join agent_missions m on m.id=j.mission_id join work_projects p on p.id=m.project_id where j.id=p_task $$;
    create function public.developer_delivery_capacity(p_task uuid) returns jsonb language sql stable as
      $$ select jsonb_build_object('guaranteed',true,'remaining',jsonb_build_object('native',jsonb_build_object('calls',1)),
          'approvalId',(select a.id from benchmark_native_spending_approvals a where a.task_id=p_task and a.developer_authority is not null
            and not exists(select 1 from benchmark_native_spending_approvals c where c.previous_developer_approval_id=a.id) limit 1)) $$;`);
  await client.query(definition(source(newestFile('developer_lifecycle_continue')), 'developer_lifecycle_continue'));
  // Both functions the plan replaces, as the migrations before it define them (it refuses any other), with the access
  // production gives them; the replacement must keep it.
  for (const name of ['developer_delivery_position_refusal', 'developer_delivery_continuation_plan']) {
    const former = files.filter(file => file < newestFile(name) && definition(source(file), name)).at(-1);
    await client.query(definition(source(former), name));
  }
  await client.query(`
    revoke all on function public.developer_delivery_position_refusal(jsonb,jsonb), public.developer_delivery_continuation_plan(uuid,text,jsonb) from public;
    grant execute on function public.developer_delivery_position_refusal(jsonb,jsonb), public.developer_delivery_continuation_plan(uuid,text,jsonb) to service_role;`);
  await client.query(`create function public.project_org_prepare_native_hierarchy(p_task uuid, p_lease uuid) returns boolean language plpgsql security definer
    set search_path to 'public' as $function$
    declare p work_projects; n project_organization_nodes;
    begin
     select * into p from work_projects where id='${ids.project}';
     select * into n from project_organization_nodes where id='${ids.node}';
    ${hierarchyBody}
     return false;
    end $function$;
    revoke all on function public.project_org_prepare_native_hierarchy(uuid,uuid) from public;`);
  await client.query(claim);
  await client.query('revoke all on function public.developer_claim_dispatch_without_task4a_guard(uuid,text) from public;');
  // What the recovery of parked dispatches reads besides the tables above.
  await client.query(`create table public.managed_agents (id uuid, config jsonb, version integer, archived boolean);
    create function public.project_provider_mode(p_project uuid) returns boolean language sql stable as $$ select false $$;
    create function public.project_canonical(p_value jsonb) returns text language sql immutable as $$ select p_value::text $$;`);
  await client.query(recovery);
  await client.query(`revoke all on function public.recover_project_development_dispatch(uuid) from public;
    grant execute on function public.recover_project_development_dispatch(uuid) to service_role;`);
};

before(async () => {
  cluster = await startCluster('first-run-delivery-plan-');
  const admin = await cluster.connect();
  await admin.query('create database otherhierarchy');
  await admin.query('create database otherclaim');
  await admin.query('create database otherplan');
  await admin.query('create database driftedplan');
  first = source(newestFile('developer_first_run_baseline'));
  plan = source(newestFile('developer_delivery_position_refusal'));
  assert.equal(newestFile('developer_delivery_continuation_plan'), newestFile('developer_delivery_position_refusal'));
  // The early return the migration replaces, exactly as the migration quotes it, and the claim as the migrations define it.
  hierarchyAnchor = first.match(/\$old\$([\s\S]*?)\$old\$/)[1];
  claimSource = definition(source(newestFile('developer_claim_dispatch_without_task4a_guard')), 'developer_claim_dispatch_without_task4a_guard');
  db = await cluster.connect();
  await install(db, {hierarchyBody: hierarchyAnchor, claim: claimSource});
  accessBefore = await access(db, predecessors);
  await db.query(first); await db.query(plan);
  // A healthy organization project whose development task was prepared and never attempted.
  const authority = JSON.stringify({version: 'ordinary-developer-v1', scopeHash: scope, limits: {cumulativeTokens: 1000}, binding});
  const row = {project: ids.project, scope, mission: ids.mission, task: ids.task, account: ids.account, root: ids.root, authority, worker: ids.worker, owner: ids.owner,
    manager: ids.manager, node: ids.node, workPackage: ids.workPackage, run: ids.run, contract: ids.contract, sibling: ids.sibling};
  await db.query(`insert into work_projects(id,status,phase,organization_version,approved_hash,approval_hash,objective,clarifications,deadline,active_mission_id)
      values (:project,'running','development',1,:scope,:scope,'Build the game','',now()+interval '30 days',:mission);
    insert into agent_missions(id,project_id,status) values (:mission,:project,'running');
    insert into mission_assignments(id,mission_id,role,status,agent_id) values (:task,:mission,'development','running',:worker);
    insert into agent_tasks(id,status,kind,external) values (:task,'dispatching','development',jsonb_build_object('projectId',:project::text));
    insert into benchmark_budget_accounts(id) values (:account);
    insert into benchmark_native_spending_approvals(id,owner_id,task_id,project_id,account_id,trial_id,deadline,max_tokens,developer_authority,created_at)
     values (:root,:owner,:task,:project,:account,null,now()+interval '1 day',1000,:authority::jsonb,now());
    insert into project_organization_authority(project_id,owner_id,objective_hash,autonomous_execution)
     values (:project,:owner,encode(sha256(convert_to('Build the game','UTF8')),'hex'),true);
    insert into project_organization_nodes(id,project_id,parent_id,agent_id,kind,status,tools,deadline) values
     (:manager,:project,null,gen_random_uuid(),'project_director','active','{}',now()+interval '30 days'),
     (:node,:project,:manager,:worker,'worker','active','{development}',now()+interval '30 days'),
     (:sibling,:project,:manager,gen_random_uuid(),'worker','active','{review}',now()+interval '30 days');
    insert into project_organization_assignments(assignment_id,node_id) values (:task,:node);
    insert into project_organization_scope_grants(node_id,scope_hash) values (:node,:scope);
    insert into project_work_packages(id,project_id,manager_id,worker_id,scope_hash,status) values (:workPackage,:project,:manager,:node,:scope,'running');
    insert into project_work_package_attempts(package_id,attempt,mission_id) values (:workPackage,1,:mission);
    insert into project_runs(id,project_id,mission_id,binding) values (:run,:project,:mission,jsonb_build_object('allowedPaths',jsonb_build_array('games/'),'scopeHash',:scope::text));
    insert into project_worker_contracts(id,project_id,package_id,role,contract) values (:contract,:project,:workPackage,'development',jsonb_build_object('paths',jsonb_build_array('games/')));`
    .replace(/(?<!:):([a-zA-Z]+)\b/g, (text, name) => name in row ? `'${row[name]}'` : text));
}, {timeout: 120000});
after(async () => { await cluster?.stop(); });

const baselineNow = () => value('select public.developer_first_run_baseline($1) b', [ids.task]);
const ready = (task = ids.task) => value('select public.project_org_native_ready($1) r', [task]);
// The same conditions with (true) or without (false) the deadlines of the project and of the worker node.
const condition = (deadlines, task = ids.task) => value('select public.project_org_native_condition($1,$2) r', [task, deadlines]);
const claim = (approval, at = release) => value('select public.developer_claim_dispatch_without_task4a_guard($1,$2) r', [approval, at]);
const continuation = (r, cp) => value('select public.developer_delivery_continuation_plan($1::uuid,$2,$3::jsonb) p', [ids.task, r, cp === null ? null : JSON.stringify(cp)]);
const continued = (cp, at = release) => value('select public.developer_lifecycle_continue($1,$2,$3::jsonb) r', [ids.task, at, JSON.stringify(cp)]);
const prepared = () => value('select public.project_org_prepare_native_hierarchy($1,null) r', [ids.task]);
const snapshot = {binding: {taskId: ids.task, projectId: ids.project, scopeHash: scope},
  snapshot: {task: {status: 'dispatching', external: {}}, approval: {id: ids.plan, consumed_at: null}}, stable: {calls: {unsettled: 0}}};
const refusal = (s, cp) => value('select public.developer_delivery_position_refusal($1::jsonb,$2::jsonb) r', [JSON.stringify(s), JSON.stringify(cp)]);
const changed = (path, v) => { const s = structuredClone(snapshot); let o = s; for (const k of path.slice(0, -1)) o = o[k]; o[path.at(-1)] = v; return s; };
const stoppedTask = changed(['snapshot', 'task', 'status'], 'blocked');
const {kind: baselineKind, ...withoutKind} = baselineOf();
// The delivery plan decided from the baseline: the binding and the account of the first approval, the first of three dispatches.
const planAuthority = (checkpoint = baselineOf()) => JSON.stringify({version: 'ordinary-developer-v1', scopeHash: scope, limits: {cumulativeTokens: 1000}, binding,
  checkpoint, releaseSha: release, delivery: {kind: 'delivery-plan-v1'},
  deliveryAuthorization: {kind: 'delivery-authorization-v1', rootApprovalId: ids.plan, ordinal: 1, sequence: 1, maxDispatches: 3}});
const decided = `insert into benchmark_native_spending_approvals(id,owner_id,task_id,project_id,account_id,trial_id,deadline,max_tokens,previous_developer_approval_id,developer_authority,created_at)
  values ('${ids.plan}','${ids.owner}','${ids.task}','${ids.project}','${ids.account}',null,now()+interval '3 days',1000,'${ids.root}','${planAuthority()}'::jsonb,now());`;
// What the dispatcher saves once the issue exists, what reconciliation saves for a run that ended blocked, the record
// of a claimed dispatch that started no run, and the grant a run receives.
const submitted = `update agent_tasks set status='submitted',external=external||'{"issueNumber":7,"issueUrl":"https://example.invalid/issues/7","repository":"example/repository"}'::jsonb;`;
const blocked = (receipt = {}) => `update agent_tasks set status='blocked',external=external||jsonb_build_object('runUrl','https://example.invalid/runs/777','prUrl',null,
  'receipt','${JSON.stringify({version: 1, run_id: 777, issue_number: 7, pr_url: null, outcome: 'BLOCKED', ...receipt})}'::jsonb);`;
const stopped = (approvalId, over = {}) => `update agent_tasks set status='blocked',external=external||jsonb_build_object('dispatchStop',
  '${JSON.stringify({kind: 'infrastructure', continuable: true, phase: 'dispatch', approvalId, claimedAt: '2026-01-01T00:00:00Z', releaseSha: release, detail: 'no run started', ...over})}'::jsonb);`;
const granted = approval => `insert into benchmark_execution_grants(id,developer_approval_id,account_id,mission_assignment_id) values ('${ids.grant}','${approval}','${ids.account}','${ids.task}');
  update benchmark_native_spending_approvals set consumed_at=now() where id='${approval}';`;
const revoked = approval => `update benchmark_native_spending_approvals set revoked_at=now() where id='${approval}';`;
const event = (name, data) => `insert into project_events(id,project_id,event,data) values (gen_random_uuid(),'${ids.project}','${name}','${JSON.stringify(data)}');`;
const claims = () => value(`select count(*)::int n from project_events where event='developer_native_dispatch_claimed'`);

test('a predecessor that differs at a patched line refuses the whole migration and leaves nothing behind', {timeout: 60000}, async () => {
  const added = client => client.query(`select proname from pg_proc where proname=any($1) order by 1`, [created]).then(result => result.rows.map(row => row.proname));
  // The hierarchy without its exact early return.
  const hierarchy = await cluster.connect('otherhierarchy');
  await install(hierarchy, {hierarchyBody: ' if p.id is null then return true;end if;', claim: claimSource});
  const hierarchyBefore = await definitions(hierarchy);
  await assert.rejects(hierarchy.query(first), /Unexpected predecessor of project_org_prepare_native_hierarchy/);
  await hierarchy.query('rollback');
  assert.deepEqual(await added(hierarchy), [], 'nothing was created');
  assert.deepEqual(await definitions(hierarchy), hierarchyBefore);
  // The claim without its exact capacity line: the hierarchy patch made before it is undone as well.
  const line = ' capacity:=public.developer_delivery_capacity(a.task_id);';
  assert.equal(claimSource.split(line).length, 2, 'the claim holds its capacity line exactly once');
  const other = await cluster.connect('otherclaim');
  await install(other, {hierarchyBody: hierarchyAnchor, claim: claimSource.replace(line, ' capacity := public.developer_delivery_capacity(a.task_id);')});
  const claimBefore = await definitions(other);
  await assert.rejects(other.query(first), /Unexpected predecessor of developer_claim_dispatch_without_task4a_guard/);
  await other.query('rollback');
  assert.deepEqual(await added(other), [], 'nothing was created');
  assert.deepEqual(await definitions(other), claimBefore, 'the hierarchy is as it was');
});

test('the delivery plan of a first run refuses to be installed before its baseline', {timeout: 60000}, async () => {
  const early = await cluster.connect('otherplan');
  await install(early, {hierarchyBody: hierarchyAnchor, claim: claimSource});
  const untouched = await definitions(early);
  await assert.rejects(early.query(plan), /The first-run baseline must be installed before its delivery plan/);
  await early.query('rollback');
  assert.deepEqual(await definitions(early), untouched);
});

test('the delivery plan of a first run replaces only the two functions it was written for', {timeout: 60000}, async () => {
  const drifted = await cluster.connect('driftedplan');
  await install(drifted, {hierarchyBody: hierarchyAnchor, claim: claimSource});
  await drifted.query(first);
  for (const name of ['developer_delivery_position_refusal', 'developer_delivery_continuation_plan']) {
    const {rows: [{genuine}]} = await drifted.query('select pg_get_functiondef(p.oid) genuine from pg_proc p where p.proname=$1', [name]);
    // A change somebody else made to it, however small, is never overwritten.
    await drifted.query(genuine.replace(/\bbegin\b/, () => 'begin -- another change'));
    const untouched = await definitions(drifted);
    await assert.rejects(drifted.query(plan), new RegExp('Unexpected predecessor of public\\.' + name));
    await drifted.query('rollback');
    assert.deepEqual(await definitions(drifted), untouched, name);
    await drifted.query(genuine);
  }
  await drifted.query(plan);
});

test('the replaced and patched functions keep their rights and configuration, and applying both migrations again changes nothing', async () => {
  assert.deepEqual(await access(db, predecessors), accessBefore, 'replaced and patched functions keep their owner, owner rights, configuration and access');
  for (const row of await access(db, created)) {
    assert.equal(row.prosecdef, true, row.proname);
    assert.equal(row.provolatile, 's', `${row.proname} is stable: it cannot write`);
    assert.deepEqual(row.proconfig, ['search_path=public, pg_temp'], row.proname);
    assert.deepEqual(row.acl.split(',').map(entry => entry.split('=')[0]).sort(), ['postgres', 'service_role'], row.proname);
  }
  const body = name => value(`select pg_get_functiondef(p.oid) from pg_proc p where p.proname=$1`, [name]);
  assert.match(await body('project_org_prepare_native_hierarchy'), /first-run-delivery-chain-leaf/);
  const claimBody = await body('developer_claim_dispatch_without_task4a_guard');
  assert.ok(claimBody.includes('first-run-claim-attested') && claimBody.indexOf('first-run-claim-attested') < claimBody.indexOf(' capacity:=public.developer_delivery_capacity(a.task_id);'),
    'the claim is tested before its capacity line');
  const once = await definitions(db);
  assert.deepEqual(once.map(row => row.proname), functions);
  await db.query(first); await db.query(plan);
  assert.deepEqual(await definitions(db), once, 'running the migrations again changes nothing');
  assert.deepEqual(await access(db, predecessors), accessBefore);
});

test('a task of an organization project that waits for its first authority is left to its own worker and never ends the project', async () => {
  // Nothing was prepared for the task: no approval, no delegation, no attempt. Its worker polls it.
  const agent = JSON.stringify({instructions: 'Build', development: true}), input = 'Implement the approved milestone.';
  const waiting = `delete from benchmark_native_spending_approvals; delete from project_organization_native_delegations;
    insert into managed_agents(id,config,version,archived) values ('${ids.worker}','${agent}',1,false);
    update work_projects set token_allowance=1000000,repository_id='${ids.other}',repository_full_name='example/repository' where id='${ids.project}';
    update agent_missions set token_allowance=1000000,actual_tokens=0,reserved_tokens=0,calls=0,max_calls=8,deadline=now()+interval '1 day',repository_id='${ids.other}',
      team=jsonb_build_array(jsonb_build_object('id','${ids.worker}','version',1,'config','${agent}'::jsonb)) where id='${ids.mission}';
    update mission_assignments set status='waiting_external',available_at=now(),updated_at=now(),payload=jsonb_build_object('approved',true,'development_input','${input}') where id='${ids.task}';
    update agent_tasks set external='{}'::jsonb,agent_id='${ids.worker}',snapshot='${agent}'::jsonb,definition_version=1,initial_input='${input}',input='${input}',request_id='request',
      repository_id='${ids.other}',repository_full_name='example/repository' where id='${ids.task}';`;
  const look = () => value('select public.recover_project_development_dispatch($1) r', [ids.task]);
  const state = async () => (await db.query(`select p.status project, m.status mission, j.status assignment, t.status task,
    (select count(*)::int from project_events) events from work_projects p join agent_missions m on m.id=p.active_mission_id
    join mission_assignments j on j.mission_id=m.id join agent_tasks t on t.id=j.id where p.id='${ids.project}'`)).rows[0];
  const parked = {project: 'running', mission: 'running', assignment: 'waiting_external', task: 'dispatching', events: 0};
  await within(waiting, async () => {
    for (let pass = 0; pass < 3; pass++) { assert.equal(await look(), false); assert.deepEqual(await state(), parked, `pass ${pass + 1}`); }
    // A worker that died while it held the task is still replaced, and so is a parked task outside an organization.
    await part(`update mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()-interval '1 minute'`, async () => {
      assert.equal(await look(), true); assert.deepEqual(await state(), {...parked, events: 1});
    });
    await part(`update work_projects set organization_version=null`, async () => { assert.equal(await look(), true); assert.equal((await state()).events, 1); });
    // The predecessor counted the wait as a recovery and ended the project at its second look.
    await part(recoverySource.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'), async () => {
      assert.equal(await look(), true); assert.deepEqual(await state(), {...parked, events: 1});
      await db.query(`update mission_assignments set updated_at=now()+interval '1 minute'`);
      assert.equal(await look(), false); assert.deepEqual(await state(), {...parked, project: 'blocked', mission: 'blocked', assignment: 'failed', events: 2});
    });
  });
});

test('a task that was never attempted is at the commit its first run starts from, and only while nothing of it ran', async () => {
  // The run starts from the binding's base commit, not from the approved baseline.
  assert.deepEqual(await baselineNow(), baselineOf());
  for (const [label, setup] of [
    ['an explicit unattempted marker', `update agent_tasks set external=external||'{"attempted":false}'`],
    ['a blocked task', `update agent_tasks set status='blocked'`],
    ['the markers of a decided first plan', `update agent_tasks set external=external||'{"developerApprovalId":"x","lifecycleProposalId":"y"}'`],
    ['a first approval whose window ended', `update benchmark_native_spending_approvals set deadline=now()-interval '1 hour'`],
  ]) assert.deepEqual(await within(setup, baselineNow), baselineOf(), label);
  for (const [label, setup] of [
    ['an attempt', `update agent_tasks set external=external||'{"attempted":true}'`],
    ['an unreadable attempt marker', `update agent_tasks set external=external||'{"attempted":null}'`],
    ...runMarkers.map(marker => [`the marker ${marker}`, `update agent_tasks set external=external||'{"${marker}":null}'`]),
    ['a submitted task', `update agent_tasks set status='submitted'`],
    ['saved state that is not an object', `update agent_tasks set external='[]'`],
    ['another kind of task', `update agent_tasks set kind='review'`],
    ['an execution grant of an approval', `insert into benchmark_execution_grants(id,developer_approval_id) values (gen_random_uuid(),'${ids.root}')`],
    ['an execution grant of the assignment', `insert into benchmark_execution_grants(id,mission_assignment_id) values (gen_random_uuid(),'${ids.task}')`],
    ['an execution grant of the account', `insert into benchmark_execution_grants(id,account_id) values (gen_random_uuid(),'${ids.account}')`],
    ['a budget call', `insert into benchmark_budget_calls(id,account_id,state) values (gen_random_uuid(),'${ids.account}','settled')`],
    ['a model call', `insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`],
    ['a claimed approval', event('developer_native_dispatch_claimed', {approvalId: ids.root})],
    ['a claim for the task', event('developer_native_dispatch_claimed', {taskId: ids.task})],
    ['a first approval with a checkpoint', `update benchmark_native_spending_approvals set developer_authority=developer_authority||'{"checkpoint":{}}'`],
    ['a consumed first approval', `update benchmark_native_spending_approvals set consumed_at=now()`],
    ['a benchmark approval', `update benchmark_native_spending_approvals set trial_id=gen_random_uuid()`],
    ['an invalid start commit', `update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{binding,baseSha}','"short"')`],
    ['a start commit of another project', `update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{binding,projectId}','"${ids.other}"')`],
    ['two first approvals', `insert into benchmark_native_spending_approvals(id,task_id,project_id,account_id,deadline,developer_authority)
      select gen_random_uuid(),task_id,project_id,account_id,now(),developer_authority from benchmark_native_spending_approvals where id='${ids.root}'`],
  ]) assert.equal(await within(setup, baselineNow), null, label);
  // The delivery plan decided from the baseline keeps it; an approval from any other checkpoint voids it.
  await within(decided, async () => {
    assert.deepEqual(await baselineNow(), baselineOf(), 'the baseline survives its own delivery decision');
    assert.equal(await part(`update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{checkpoint,checkpointSha}','"${hex('f', 40)}"') where id='${ids.plan}'`, baselineNow), null);
    assert.equal(await part(`update benchmark_native_spending_approvals set consumed_at=now() where id='${ids.plan}'`, baselineNow), null);
  });
});

test('a revoked approval of the task voids the baseline', async () => {
  assert.equal(await within(revoked(ids.root), baselineNow), null, 'a revoked first approval');
  await within(decided, async () => {
    assert.deepEqual(await baselineNow(), baselineOf());
    assert.equal(await part(revoked(ids.root), baselineNow), null, 'a revoked first approval under a live plan');
    assert.equal(await part(revoked(ids.plan), baselineNow), null, 'a revoked plan approval');
    assert.deepEqual(await part(`update benchmark_native_spending_approvals set deadline=now()-interval '1 hour'`, baselineNow), baselineOf(), 'approvals whose windows ended are not revoked');
    // A chain continued for a new release: an approval between the first and the newest.
    await part(null, async () => {
      const next = await continued(baselineOf(), moved);
      assert.deepEqual(await baselineNow(), baselineOf());
      assert.equal(await part(revoked(ids.plan), baselineNow), null, 'a revoked approval between the first and the newest');
      assert.equal(await part(revoked(ids.plan), () => claim(next.approvalId, moved)), false, 'its newest approval is not claimed');
      assert.equal(await part(revoked(ids.root), () => claim(next.approvalId, moved)), false);
      assert.equal(await claim(next.approvalId, moved), true, 'nothing revoked');
    });
    // The same after a claimed dispatch that never received a grant.
    assert.equal(await claim(ids.plan), true);
    assert.deepEqual(await baselineNow(), baselineOf());
    assert.equal(await part(revoked(ids.root), baselineNow), null, 'a revoked first approval after a claim');
    assert.equal(await part(revoked(ids.plan), baselineNow), null, 'a revoked plan approval after a claim');
  });
});

test('a claimed first-run plan that never received a grant is still at the commit its first run starts from', async () => {
  await within(decided, async () => {
    assert.equal(await claim(ids.plan), true, 'the dispatch of the plan is claimed');
    assert.equal(await value(`select external->>'attempted' from agent_tasks where id=$1`, [ids.task]), 'true');
    assert.equal(await claims(), 1);
    assert.deepEqual(await baselineNow(), baselineOf(), 'claimed, never granted');
    for (const [label, setup] of [
      ['the issue of the dispatch', submitted],
      ['a run that ended blocked before a grant', submitted + blocked({stop: 'capacity_not_guaranteed', continuable: true})],
      ['a blocked run without a typed stop', submitted + blocked()],
      ['a recorded dispatch stop', submitted + stopped(ids.plan)],
      ['a dispatch that reconciliation gave up', `update agent_tasks set status='blocked',external=external||'{"dispatchFailure":{"kind":"permanent"}}'`],
      ['a second claimed dispatch of the task', event('developer_native_dispatch_claimed', {taskId: ids.task})],
      ['approvals whose windows ended', `update benchmark_native_spending_approvals set deadline=now()-interval '1 hour'`],
      ['a pull request recorded as none', `update agent_tasks set external=external||'{"prUrl":null,"prNumber":null}'`],
      ['an admission of another task by the project dispatcher', event('dispatch_admitted', {task: ids.foreign})],
    ]) assert.deepEqual(await part(setup, baselineNow), baselineOf(), label);
    for (const [label, setup] of [
      ['an execution grant of the plan', `insert into benchmark_execution_grants(id,developer_approval_id) values (gen_random_uuid(),'${ids.plan}')`],
      ['an execution grant of the assignment', `insert into benchmark_execution_grants(id,mission_assignment_id) values (gen_random_uuid(),'${ids.task}')`],
      ['an execution grant of the account', `insert into benchmark_execution_grants(id,account_id) values (gen_random_uuid(),'${ids.account}')`],
      ['a budget call', `insert into benchmark_budget_calls(id,account_id,state) values (gen_random_uuid(),'${ids.account}','settled')`],
      ['a model call', `insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`],
      ['a consumed plan approval', `update benchmark_native_spending_approvals set consumed_at=now() where id='${ids.plan}'`],
      ['a consumed first approval', `update benchmark_native_spending_approvals set consumed_at=now() where id='${ids.root}'`],
      ['a run that finished its work', submitted + blocked({outcome: 'READY'})],
      ['a receipt without an outcome', `update agent_tasks set external=external||'{"receipt":{}}'`],
      ['a receipt that is not an object', `update agent_tasks set external=external||'{"receipt":"BLOCKED"}'`],
      ['a pull request', `update agent_tasks set external=external||'{"prUrl":"https://example.invalid/pull/1"}'`],
      ['a pull request number', `update agent_tasks set external=external||'{"prNumber":1}'`],
      ['a completed task', `update agent_tasks set status='completed'`],
      ['a ready task', `update agent_tasks set status='ready'`],
      ['a failed task', `update agent_tasks set status='failed'`],
      ['a dispatch under an approval of another task', `update agent_tasks set external=external||'{"developerApprovalId":"${ids.foreignApproval}"}'`],
      ['an admission by the project dispatcher', event('dispatch_admitted', {task: ids.task})],
      ['a later approval from another checkpoint', `insert into benchmark_native_spending_approvals(id,task_id,project_id,account_id,deadline,previous_developer_approval_id,developer_authority)
        values ('${ids.next}','${ids.task}','${ids.project}','${ids.account}',now()+interval '3 days','${ids.plan}','${planAuthority(baselineOf({checkpointSha: baseline}))}'::jsonb)`],
      ['saved state that is not an object', `update agent_tasks set external='[]'`],
    ]) assert.equal(await part(setup, baselineNow), null, label);
  });
  // The project dispatcher starts a run without a developer grant. Its admission counts before the first claim as
  // well, and for whatever project it was recorded.
  for (const admission of [event('dispatch_admitted', {task: ids.task}), event('dispatch_admitted', {task: ids.task}).replace(ids.project, ids.other)])
    for (const setup of ['', decided]) assert.equal(await within(setup + admission, baselineNow), null);
  // An attempted task without a plan decided from the baseline has no baseline.
  assert.equal(await within(`update agent_tasks set external=external||'{"attempted":true,"dispatchStartedAt":"x"}'`, baselineNow), null);
});

test('the plan is positioned at the baseline of a task that is not running and has nothing unsettled', async () => {
  await within(decided, async () => {
    assert.equal(await refusal(snapshot, baselineOf()), null);
    assert.equal(await refusal(stoppedTask, baselineOf()), null);
    assert.equal(await refusal(snapshot, baselineOf({checkpointSha: baseline})), 'checkpoint_binding', 'another commit');
    assert.equal(await refusal(snapshot, {...baselineOf(), approvalId: 'x'}), 'checkpoint_binding', 'an extra field');
    assert.equal(await refusal(changed(['binding', 'projectId'], ids.other), baselineOf()), 'checkpoint_binding', 'another project');
    assert.equal(await refusal(changed(['snapshot', 'task', 'status'], 'submitted'), baselineOf()), 'run_in_flight');
    assert.equal(await refusal(changed(['stable', 'calls', 'unsettled'], 1), baselineOf()), 'calls_unsettled');
    assert.equal(await refusal(snapshot, withoutKind), 'checkpoint_binding', 'a checkpoint without the kind follows the unchanged rules');
    assert.equal(await part(`insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`, () => refusal(snapshot, baselineOf())), 'checkpoint_binding', 'after a model call');
  });
  assert.equal(await within(`update agent_tasks set external=external||'{"attempted":true}'`, () => refusal(snapshot, baselineOf())), 'checkpoint_binding',
    'an attempted task without a plan');
});

test('the position is refused while the organization is not ready, and returns after a dispatch that never received a grant', async () => {
  await within(decided, async () => {
    assert.equal(await refusal(snapshot, baselineOf()), null);
    for (const setup of [`delete from project_organization_scope_grants`, `update project_organization_nodes set status='blocked' where id='${ids.node}'`,
      `update project_work_packages set scope_hash='${hex('e', 64)}'`, `update work_projects set status='paused'`])
      assert.equal(await part(setup, () => refusal(snapshot, baselineOf())), 'organization_not_ready', setup);
    assert.equal(await part(`delete from project_organization_scope_grants`, () => refusal(snapshot, baselineOf({checkpointSha: baseline}))), 'checkpoint_binding',
      'the baseline is compared first');
    assert.equal(await part(`delete from project_organization_scope_grants`, () => refusal(changed(['snapshot', 'task', 'status'], 'submitted'), baselineOf())), 'organization_not_ready',
      'the organization is tested before the run');
    // What the decision revives does not refuse it: a stopped project, mission, assignment and task.
    assert.equal(await part(`update work_projects set status='blocked'; update agent_missions set status='blocked'; update mission_assignments set status='failed',lease=null;
      update agent_tasks set status='blocked'`, () => refusal(stoppedTask, baselineOf())), null);
    // Claimed and never granted: in flight until the dispatch is over, then positioned at the baseline again.
    assert.equal(await claim(ids.plan), true);
    assert.equal(await refusal(snapshot, baselineOf()), 'run_in_flight', 'claimed and dispatching');
    assert.equal(await refusal(changed(['snapshot', 'task', 'status'], 'submitted'), baselineOf()), 'run_in_flight');
    assert.equal(await refusal(stoppedTask, baselineOf()), null, 'the dispatch ended without a grant');
    assert.equal(await part(`delete from project_organization_scope_grants`, () => refusal(stoppedTask, baselineOf())), 'organization_not_ready');
    assert.equal(await part(granted(ids.plan), () => refusal(stoppedTask, baselineOf())), 'checkpoint_binding', 'a granted run has its own checkpoint');
  });
});

test('a passed deadline of the project or of the worker node leaves the plan decidable, and the claim waits until it was moved', async () => {
  const past = `now()-interval '1 minute'`, later = `now()+interval '3 days'`;
  await within(decided, async () => {
    for (const [reason, label, lapse, move] of [
      ['project_deadline', 'the project deadline passed', `update work_projects set deadline=${past}`, `update work_projects set deadline=${later}`],
      ['worker_node', 'the deadline of the worker node passed', `update project_organization_nodes set deadline=${past} where id='${ids.node}'`,
        `update project_organization_nodes set deadline=${later} where id='${ids.node}'`],
      ['project_deadline', 'every deadline of the project passed', `update work_projects set deadline=${past}; update project_organization_nodes set deadline=${past}`,
        `update work_projects set deadline=${later}; update project_organization_nodes set deadline=${later}`],
    ]) await part(lapse, async () => {
      assert.equal(await ready(), reason, label);
      assert.equal(await condition(false), null, `${label}: nothing a decision cannot restore`);
      // The offer and the decision of a plan ask the position first; the decision then moves both deadlines.
      assert.equal(await refusal(snapshot, baselineOf()), null, `${label}: a task that awaits its dispatch`);
      assert.equal(await refusal(stoppedTask, baselineOf()), null, `${label}: a stopped task`);
      // Every other rule of the position holds as before.
      assert.equal(await refusal(snapshot, baselineOf({checkpointSha: baseline})), 'checkpoint_binding', label);
      assert.equal(await refusal(changed(['snapshot', 'task', 'status'], 'submitted'), baselineOf()), 'run_in_flight', label);
      assert.equal(await refusal(changed(['stable', 'calls', 'unsettled'], 1), baselineOf()), 'calls_unsettled', label);
      assert.equal(await part(`delete from project_organization_scope_grants`, () => refusal(stoppedTask, baselineOf())), 'organization_not_ready',
        `${label}: a condition the decision does not restore still refuses`);
      // The claim reads both deadlines: nothing is claimed, recorded or attempted until they were moved.
      assert.equal(await claim(ids.plan), false, `${label}: not claimed`);
      assert.equal(await claims(), 0, label);
      assert.equal(await value(`select status||':'||(external ? 'attempted')::text from agent_tasks where id=$1`, [ids.task]), 'dispatching:false', label);
      await db.query(move);
      assert.equal(await ready(), null, `${label}: moved, as the decision of a plan moves it`);
      assert.equal(await claim(ids.plan), true, `${label}: claimed once the deadline was moved`);
    });
  });
});

test('a release that moves before the first claim is rebound from the same baseline, and nothing else', async () => {
  await within(decided, async () => {
    const rebound = await continuation(moved, baselineOf());
    assert.deepEqual({eligible: rebound.eligible, reason: rebound.reason, ordinal: rebound.ordinal, sequence: rebound.sequence}, {eligible: true, reason: 'release_changed', ordinal: 1, sequence: 2});
    assert.equal((await continuation(moved, baselineOf({checkpointSha: baseline}))).reason, 'checkpoint_mismatch');
    assert.equal((await continuation(moved, withoutKind)).reason, 'checkpoint_mismatch');
    assert.equal((await continuation(moved, [1])).reason, 'checkpoint_mismatch');
    assert.equal(await part(`insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`, async () => (await continuation(moved, baselineOf())).reason),
      'checkpoint_mismatch', 'a task with history is never rebound from its baseline');
    assert.equal((await continuation(null, null)).reason, 'authority_current', 'the live read is unchanged');
    assert.equal((await continuation(release, baselineOf())).reason, 'authority_current', 'the bound release is unchanged');
    assert.equal((await continuation(moved, null)).eligible, true, 'eligibility without a checkpoint is computed as before');
    assert.equal(await part(event('developer_native_dispatch_claimed', {approvalId: ids.plan}), async () => (await continuation(moved, baselineOf())).reason), 'run_in_flight',
      'a claimed dispatch is in flight');
    // The rebound approval holds the same baseline and is claimed for the new release only.
    const next = await continued(baselineOf(), moved);
    assert.deepEqual({state: next.state, reason: next.reason, ordinal: next.ordinal}, {state: 'continued', reason: 'release_changed', ordinal: 1});
    assert.deepEqual(await value(`select developer_authority->'checkpoint' from benchmark_native_spending_approvals where id=$1`, [next.approvalId]), baselineOf());
    assert.deepEqual(await baselineNow(), baselineOf());
    assert.equal(await claim(next.approvalId, release), false, 'the former release');
    assert.equal(await claim(next.approvalId, moved), true);
    assert.deepEqual(await baselineNow(), baselineOf());
  });
});

test('a claimed dispatch that never received a grant continues from the baseline under the same decision', async () => {
  await within(decided, async () => {
    assert.equal(await claim(ids.plan), true);
    await db.query(submitted + blocked({stop: 'capacity_not_guaranteed', continuable: true, stopDetail: {kind: 'capacity_not_guaranteed', phase: 'pregrant', continuable: true}}));
    assert.deepEqual(await baselineNow(), baselineOf());
    const step = await continuation(release, baselineOf());
    assert.deepEqual({eligible: step.eligible, reason: step.reason, stop: step.stop, ordinal: step.ordinal, previousOrdinal: step.previousOrdinal, sequence: step.sequence, maxDispatches: step.maxDispatches},
      {eligible: true, reason: 'lost_dispatch', stop: 'capacity_not_guaranteed', ordinal: 2, previousOrdinal: 1, sequence: 2, maxDispatches: 3});
    const reason = async (setup, cp = baselineOf()) => part(setup, async () => (await continuation(release, cp)).reason);
    assert.equal(await reason(null, baselineOf({checkpointSha: baseline})), 'checkpoint_mismatch', 'another commit');
    assert.equal(await reason(null, {...baselineOf(), approvalId: ids.plan}), 'checkpoint_mismatch', 'an extra field');
    assert.equal(await reason(`insert into benchmark_budget_calls(id,account_id,state) values (gen_random_uuid(),'${ids.account}','settled')`), 'checkpoint_mismatch', 'a settled call of the task');
    assert.equal(await reason(`update agent_tasks set external=jsonb_set(external,'{receipt,stop}','"policy"')`), 'stop_reason_terminal', 'the stop rules of the branch are unchanged');
    assert.equal(await reason(`update agent_tasks set external=external #- '{receipt,stop}'`), 'stop_reason_unknown');
    assert.equal(await reason(`update agent_tasks set status='submitted'`), 'run_in_flight');
    // The next approval: the same decision one sequence later, the same baseline, nothing extended.
    const next = await continued(baselineOf());
    assert.deepEqual({state: next.state, reason: next.reason, previous: next.previousApprovalId, ordinal: next.ordinal}, {state: 'continued', reason: 'lost_dispatch', previous: ids.plan, ordinal: 2});
    const rows = (await db.query(`select id, previous_developer_approval_id previous, account_id, owner_id, deadline, max_tokens, consumed_at, revoked_at, developer_authority authority
      from benchmark_native_spending_approvals where id in ($1,$2)`, [ids.plan, next.approvalId])).rows;
    const from = rows.find(row => row.id === ids.plan), to = rows.find(row => row.id === next.approvalId);
    assert.equal(to.previous, ids.plan);
    assert.deepEqual(to.authority.checkpoint, baselineOf(), 'the same baseline');
    assert.equal(to.authority.deliveryAuthorization.sequence, from.authority.deliveryAuthorization.sequence + 1);
    assert.equal(to.authority.deliveryAuthorization.ordinal, 2);
    assert.equal(to.authority.deliveryAuthorization.maxDispatches, from.authority.deliveryAuthorization.maxDispatches);
    assert.equal(to.authority.deliveryAuthorization.rootApprovalId, ids.plan, 'the same decision');
    assert.equal(to.deadline.getTime(), from.deadline.getTime(), 'the same deadline');
    assert.equal(to.max_tokens, from.max_tokens);
    assert.deepEqual(to.authority.limits, from.authority.limits, 'the same limits');
    assert.deepEqual(to.authority.delivery, from.authority.delivery, 'the same plan');
    assert.deepEqual([to.account_id, to.owner_id, to.consumed_at, to.revoked_at], [from.account_id, from.owner_id, null, null]);
    assert.deepEqual(await baselineNow(), baselineOf(), 'still never granted');
    assert.equal(await claim(ids.plan), false, 'a continued approval is never claimed again');
    assert.equal(await claim(next.approvalId), true, 'the next approval is claimed from the same baseline');
    assert.deepEqual(await baselineNow(), baselineOf());
  });
});

test('a dispatch stop recorded for the claimed approval is the stop of that dispatch', async () => {
  await within(decided, async () => {
    assert.equal(await claim(ids.plan), true);
    await db.query(submitted);
    const reason = async setup => part(setup, async () => (await continuation(release, baselineOf())).reason);
    assert.equal(await reason(null), 'run_in_flight', 'no stop is recorded');
    assert.equal(await reason(stopped(ids.root)), 'run_in_flight', 'a stop that names another approval');
    assert.equal(await reason(stopped(null)), 'run_in_flight', 'a stop that names no approval');
    assert.equal(await reason(`update agent_tasks set status='blocked',external=external||'{"dispatchStop":"infrastructure"}'`), 'run_in_flight', 'a stop that is not an object');
    assert.equal(await reason(stopped(ids.plan) + `update agent_tasks set status='submitted';`), 'run_in_flight', 'the task is not stopped');
    await db.query(stopped(ids.plan));
    assert.deepEqual(await baselineNow(), baselineOf());
    const step = await continuation(release, baselineOf());
    assert.deepEqual({eligible: step.eligible, reason: step.reason, stop: step.stop, ordinal: step.ordinal, sequence: step.sequence},
      {eligible: true, reason: 'lost_dispatch', stop: 'infrastructure', ordinal: 2, sequence: 2}, 'without any run receipt');
    assert.equal(await reason(stopped(ids.plan, {continuable: false})), 'stop_reason_terminal');
    assert.equal(await reason(stopped(ids.plan, {continuable: 'true'})), 'stop_reason_terminal', 'continuable is a boolean');
    assert.equal(await reason(stopped(ids.plan, {kind: 'policy'})), 'stop_reason_terminal');
    assert.equal(await reason(stopped(ids.plan, {kind: null})), 'stop_reason_unknown');
    assert.equal(await reason(`update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{deliveryAuthorization,maxDispatches}','1') where id='${ids.plan}'`),
      'max_dispatches_reached', 'the plan size is unchanged');
    assert.equal(await reason(blocked({stop: 'policy', continuable: false})), 'lost_dispatch', 'the recorded stop of this dispatch decides, not an older receipt');
    const next = await continued(baselineOf());
    assert.deepEqual({state: next.state, reason: next.reason}, {state: 'continued', reason: 'lost_dispatch'});
    assert.deepEqual(await value(`select developer_authority->'checkpoint' from benchmark_native_spending_approvals where id=$1`, [next.approvalId]), baselineOf());
    assert.equal(await value(`select status from agent_tasks where id=$1`, [ids.task]), 'dispatching');
    assert.equal((await continuation(release, baselineOf())).reason, 'authority_current');
    // The recorded stop names the former approval: it is no stop of the next dispatch.
    assert.equal(await claim(next.approvalId), true);
    assert.equal(await reason(`update agent_tasks set status='blocked'`), 'run_in_flight');
  });
});

test('a chain without a granted run has no checkpoint but the baseline, and a granted chain keeps its own', async () => {
  const unanchored = {taskId: ids.task, projectId: ids.project, scopeHash: scope, checkpointSha: hex('f', 40), runId: '777'};
  await within(decided, async () => {
    // Never claimed, only the release moved.
    assert.equal((await continuation(moved, unanchored)).reason, 'checkpoint_mismatch', 'a checkpoint that names no run of the chain');
    assert.equal((await continuation(moved, {...unanchored, approvalId: ids.plan})).reason, 'checkpoint_mismatch');
    // Claimed, never granted, stopped.
    assert.equal(await claim(ids.plan), true);
    await db.query(submitted + blocked({stop: 'infrastructure', continuable: true}));
    assert.equal((await continuation(release, null)).eligible, true);
    assert.equal((await continuation(release, unanchored)).reason, 'checkpoint_mismatch', 'a checkpoint that names no run of the chain');
    assert.equal((await continuation(release, {...unanchored, approvalId: ids.plan})).reason, 'checkpoint_mismatch', 'a checkpoint of an approval that was never granted');
    await part(null, () => assert.rejects(continued(unanchored), /DELIVERY_CONTINUATION_REFUSED.*checkpoint_mismatch/));
    assert.equal(await value(`select count(*)::int from benchmark_native_spending_approvals where task_id=$1`, [ids.task]), 2, 'no approval is issued');
    // Granted: the run has its own checkpoint and the baseline is no position of the task any more.
    await db.query(granted(ids.plan));
    assert.equal(await baselineNow(), null);
    assert.equal((await continuation(release, baselineOf())).reason, 'checkpoint_mismatch', 'the baseline of a granted chain');
    const run = await continuation(release, {...unanchored, approvalId: ids.plan, grantId: ids.grant});
    assert.deepEqual({eligible: run.eligible, reason: run.reason, ordinal: run.ordinal, sequence: run.sequence}, {eligible: true, reason: 'infrastructure', ordinal: 2, sequence: 2});
    assert.equal((await continuation(release, unanchored)).reason, 'checkpoint_mismatch', 'a checkpoint without the approval of the run');
    assert.equal((await continuation(release, {...unanchored, approvalId: ids.plan, runId: '778'})).reason, 'checkpoint_mismatch', 'another run');
    assert.equal((await continuation(release, {...unanchored, approvalId: ids.plan, grantId: ids.root})).reason, 'checkpoint_mismatch', 'another grant');
    await part(null, () => assert.rejects(continued(baselineOf()), /DELIVERY_CONTINUATION_REFUSED.*checkpoint_mismatch/));
    const next = await continued({...unanchored, approvalId: ids.plan, grantId: ids.grant});
    assert.equal(next.state, 'continued');
    assert.equal(await value(`select developer_authority#>>'{checkpoint,runId}' from benchmark_native_spending_approvals where id=$1`, [next.approvalId]), '777');
  });
});

test('an organization task stays prepared while the newest approval of its delegated chain is live', async () => {
  await within(null, async () => {
    await db.query(`delete from benchmark_native_spending_approvals;
      insert into benchmark_native_spending_approvals(id,task_id,project_id,deadline,developer_authority) values
       ('${ids.root}','${ids.task}','${ids.project}',now()+interval '1 hour','{}'),('${ids.foreignApproval}','${ids.foreign}','${ids.project}',now()+interval '9 hour','{}');
      insert into project_organization_native_delegations(task_id,project_id,node_id,scope_hash,approval_id) values ('${ids.task}','${ids.project}','${ids.node}','${scope}','${ids.root}');`);
    assert.equal(await prepared(), true, 'a live first approval');
    await db.query(`update benchmark_native_spending_approvals set deadline=now()-interval '1 minute' where id='${ids.root}'`);
    assert.equal(await prepared(), false, 'a first approval whose window ended, alone');
    await db.query(`insert into benchmark_native_spending_approvals(id,task_id,project_id,deadline,previous_developer_approval_id,developer_authority)
      values ('${ids.plan}','${ids.task}','${ids.project}',now()+interval '3 days','${ids.root}','{}')`);
    assert.equal(await prepared(), true, 'its live delivery plan');
    await db.query(`insert into benchmark_native_spending_approvals(id,task_id,project_id,deadline,previous_developer_approval_id,developer_authority)
      values ('${ids.next}','${ids.task}','${ids.project}',now()+interval '3 days','${ids.plan}','{}')`);
    assert.equal(await prepared(), true, 'a continued plan');
    await db.query(revoked(ids.next));
    assert.equal(await prepared(), false, 'a revoked newest approval');
    await db.query(`update benchmark_native_spending_approvals set revoked_at=null,deadline=now()-interval '1 second' where id='${ids.next}'`);
    assert.equal(await prepared(), false, 'a newest approval whose window ended, under a live one');
    await db.query(`update benchmark_native_spending_approvals set previous_developer_approval_id='${ids.next}' where id='${ids.foreignApproval}'`);
    assert.equal(await prepared(), false, 'an approval of another task never counts');
    await db.query(`update benchmark_native_spending_approvals set previous_developer_approval_id=null where id='${ids.foreignApproval}'; update benchmark_native_spending_approvals set deadline=now()+interval '1 hour'`);
    assert.equal(await prepared(), true, 'the same chain, live again');
    assert.equal(await part(`update project_organization_native_delegations set scope_hash='${hex('e', 64)}'`, prepared), false, 'a delegation of another scope');
    assert.equal(await part(`update project_organization_native_delegations set node_id='${ids.manager}'`, prepared), false, 'a delegation of another node');
  });
});

test('a revoked approval anywhere in the delegated chain ends the preparation', async () => {
  await within(null, async () => {
    await db.query(`delete from benchmark_native_spending_approvals;
      insert into benchmark_native_spending_approvals(id,task_id,project_id,deadline,previous_developer_approval_id,developer_authority) values
       ('${ids.root}','${ids.task}','${ids.project}',now()-interval '1 hour',null,'{}'),
       ('${ids.plan}','${ids.task}','${ids.project}',now()+interval '3 days','${ids.root}','{}'),
       ('${ids.next}','${ids.task}','${ids.project}',now()+interval '3 days','${ids.plan}','{}');
      insert into project_organization_native_delegations(task_id,project_id,node_id,scope_hash,approval_id) values ('${ids.task}','${ids.project}','${ids.node}','${scope}','${ids.root}');`);
    assert.equal(await prepared(), true, 'nothing is revoked and the newest approval is live');
    assert.equal(await part(revoked(ids.root), prepared), false, 'the delegated first approval is revoked');
    assert.equal(await part(revoked(ids.plan), prepared), false, 'an approval between the first and the newest is revoked');
    assert.equal(await part(revoked(ids.next), prepared), false, 'the newest approval is revoked');
    assert.equal(await part(`insert into benchmark_native_spending_approvals(id,task_id,project_id,deadline,revoked_at,developer_authority)
      values ('${ids.foreignApproval}','${ids.foreign}','${ids.project}',now()+interval '1 hour',now(),'{}')`, prepared), true, 'a revoked approval of another task is no member of the chain');
    assert.equal(await prepared(), true);
  });
});

test('an approval decided from the first-run baseline is claimed only while the baseline is attested and the organization is ready', async () => {
  await within(decided, async () => {
    const refused = (label, setup) => part(setup, async () => {
      assert.equal(await claim(ids.plan), false, label);
      assert.equal(await claims(), 0, `${label}: no claim is recorded`);
      assert.equal(await value(`select status||':'||(external ? 'attempted')::text from agent_tasks where id=$1`, [ids.task]), 'dispatching:false', `${label}: the task is not attempted`);
    });
    await refused('an execution grant on the account of the task', `insert into benchmark_execution_grants(id,account_id) values (gen_random_uuid(),'${ids.account}')`);
    await refused('an execution grant of the first approval', `insert into benchmark_execution_grants(id,developer_approval_id) values (gen_random_uuid(),'${ids.root}')`);
    await refused('a settled call of the task', `insert into benchmark_budget_calls(id,account_id,state) values (gen_random_uuid(),'${ids.account}','settled')`);
    await refused('a model call of the task', `insert into mission_calls(id,job_id) values (gen_random_uuid(),'${ids.task}')`);
    await refused('a revoked first approval', revoked(ids.root));
    await refused('a checkpoint at another commit', `update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{checkpoint,checkpointSha}','"${baseline}"') where id='${ids.plan}'`);
    await refused('no scope grant of the worker', `delete from project_organization_scope_grants`);
    await refused('a stopped worker node', `update project_organization_nodes set status='blocked' where id='${ids.node}'`);
    await refused('a package bound to another scope', `update project_work_packages set scope_hash='${hex('e', 64)}'`);
    await refused('an organization authority of another objective', `update work_projects set clarifications='changed'`);
    // An approval without a first-run checkpoint is claimed as before, whatever the baseline and the organization say.
    await part(`update benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{checkpoint}','{"taskId":"${ids.task}","runId":"777"}') where id='${ids.plan}';
      delete from project_organization_scope_grants; insert into benchmark_execution_grants(id,account_id) values (gen_random_uuid(),'${ids.account}')`, async () => {
      assert.equal(await baselineNow(), null); assert.equal(await ready(), 'scope_grant');
      assert.equal(await claim(ids.plan), true, 'the checkpoint of a run');
    });
    await part(`update benchmark_native_spending_approvals set developer_authority=developer_authority-'checkpoint' where id='${ids.plan}'; delete from project_organization_scope_grants`,
      async () => assert.equal(await claim(ids.plan), true, 'no checkpoint'));
    // Attested and ready: claimed once, for the bound release.
    assert.deepEqual(await baselineNow(), baselineOf()); assert.equal(await ready(), null);
    assert.equal(await claim(ids.plan, moved), false, 'another release');
    assert.equal(await claim(ids.plan), true);
    assert.equal(await claims(), 1);
    assert.deepEqual(await value(`select jsonb_build_object('status',status,'attempted',external->'attempted','approval',external->>'developerApprovalId','release',external->>'developerReleaseSha')
      from agent_tasks where id=$1`, [ids.task]), {status: 'dispatching', attempted: true, approval: ids.plan, release});
    assert.equal(await claim(ids.plan), false, 'never twice');
  });
});

test('the organization readiness predicate names the condition that fails and writes nothing', async () => {
  const tables = (await db.query(`select tablename from pg_tables where schemaname='public' order by 1`)).rows.map(row => row.tablename);
  const digest = `select jsonb_build_object(${tables.map(table => `'${table}',(select md5(coalesce(string_agg(t::text,'|' order by t::text),'')) from public.${table} t)`).join(',')}) d`;
  // Reads the predicate in each of its forms and requires every row of every table to be what it was before the calls.
  // The form without the two deadlines is returned next to the full answer, which every other form must equal.
  const reasons = async (task = ids.task) => {
    const rows = await value(digest), answer = await ready(task), withDeadlines = await condition(true, task), unset = await condition(null, task),
      withoutDeadlines = await condition(false, task);
    assert.deepEqual(await value(digest), rows, 'no row changed');
    assert.equal(withDeadlines, answer, 'the readiness answer is the condition with both deadlines');
    assert.equal(unset, answer, 'an unset choice reads both deadlines');
    return [answer, withoutDeadlines];
  };
  assert.deepEqual(await reasons(), [null, null], 'a healthy organization');
  assert.equal(await within(null, async () => { await ready(); await ready(ids.foreign); await condition(false); await condition(true, ids.foreign); await baselineNow();
    return value('select txid_current_if_assigned() x'); }), null, 'a transaction that only reads the predicate and the baseline writes nothing');
  const other = `'${hex('e', 64)}'`, past = `now()-interval '1 minute'`;
  // The two deadlines a delivery decision moves are the only conditions the form without deadlines leaves out.
  const movedByDecision = ['the project deadline passed', 'a node whose deadline passed'];
  for (const [expected, label, setup] of [
    ['project_deadline', 'the project deadline passed', `update work_projects set deadline=${past}`],
    ['project_deadline', 'a project without a deadline', `update work_projects set deadline=null`],
    ...['paused', 'stopped', 'completed', 'failed', 'awaiting_input', 'awaiting_approval'].map(status => ['project_status', `a ${status} project`, `update work_projects set status='${status}'`]),
    ['project_scope', 'a scope approval that changed', `update work_projects set approval_hash=${other}`],
    ['project_scope', 'no approved scope', `update work_projects set approved_hash=null,approval_hash=null`],
    ['organization_authority', 'no organization authority', `delete from project_organization_authority`],
    ['organization_authority', 'an authority without autonomous execution', `update project_organization_authority set autonomous_execution=false`],
    ['organization_authority', 'an authority bound to another objective', `update work_projects set clarifications='changed'`],
    ['worker_node', 'an assignment bound to no node', `delete from project_organization_assignments`],
    ['worker_node', 'a node held by another worker', `update project_organization_nodes set agent_id=gen_random_uuid() where id='${ids.node}'`],
    ['worker_node', 'a node that is no worker', `update project_organization_nodes set kind='manager' where id='${ids.node}'`],
    ['worker_node', 'a stopped node', `update project_organization_nodes set status='blocked' where id='${ids.node}'`],
    ['worker_node', 'an accepted node', `update project_organization_nodes set status='accepted' where id='${ids.node}'`],
    ['worker_node', 'a node without the development tool', `update project_organization_nodes set tools='{review}' where id='${ids.node}'`],
    ['worker_node', 'a node whose deadline passed', `update project_organization_nodes set deadline=${past} where id='${ids.node}'`],
    ['dependencies', 'an unaccepted dependency of the worker', `insert into project_organization_dependencies(project_id,node_id,depends_on) values ('${ids.project}','${ids.node}','${ids.sibling}')`],
    ['dependencies', 'an unaccepted dependency of its manager', `insert into project_organization_dependencies(project_id,node_id,depends_on) values ('${ids.project}','${ids.manager}','${ids.sibling}')`],
    ['scope_grant', 'no scope grant of the worker', `delete from project_organization_scope_grants`],
    ['scope_grant', 'a grant of another scope', `update project_organization_scope_grants set scope_hash=${other}`],
    ['scope_grant', 'a grant of another node', `update project_organization_scope_grants set node_id='${ids.sibling}'`],
    ['package', 'a mission without a package', `delete from project_work_package_attempts`],
    ['package', 'a package attempt of another mission', `update project_work_package_attempts set mission_id=gen_random_uuid()`],
    ['package_worker', 'a package of another worker', `update project_work_packages set worker_id='${ids.sibling}'`],
    ['package_worker', 'a package under another manager', `update project_work_packages set manager_id='${ids.sibling}'`],
    ['package_paths', 'contract paths that differ from the run binding', `update project_worker_contracts set contract='{"paths":["other/"]}'`],
    ['package_paths', 'a package without a development contract', `update project_worker_contracts set role='review'`],
    ['package_paths', 'a mission without a run binding', `delete from project_runs`],
    ['package_scope', 'a package scope that differs from the run binding', `update project_work_packages set scope_hash=${other}`],
    ['package_scope', 'a run bound to another scope', `update project_runs set binding=jsonb_set(binding,'{scopeHash}','"x"')`],
    ['task_unbound', 'an assignment outside a project', `update agent_missions set project_id=null`],
    ['task_unbound', 'a task without an assignment', `delete from mission_assignments`],
  ]) assert.deepEqual(await within(setup, reasons), [expected, movedByDecision.includes(label) ? null : expected], label);
  // What a delivery decision revives, and what the delivery terms and the capacity hold, is no condition here.
  for (const [label, setup] of [
    ['a blocked project', `update work_projects set status='blocked'`],
    ['a blocked mission', `update agent_missions set status='blocked'`],
    ['a failed assignment without a lease', `update mission_assignments set status='failed',lease=null,lease_until=null`],
    ['a blocked task', `update agent_tasks set status='blocked'`],
    ['a package that left its running status', `update project_work_packages set status='repair'`],
    ['an accepted dependency', `update project_organization_nodes set status='accepted' where id='${ids.sibling}';
      insert into project_organization_dependencies(project_id,node_id,depends_on) values ('${ids.project}','${ids.node}','${ids.sibling}')`],
    ['a first approval whose window ended', `update benchmark_native_spending_approvals set deadline=${past}`],
    ['a project outside the organization, whatever else is missing', `update work_projects set organization_version=0,deadline=${past}; delete from project_organization_authority;
      delete from project_organization_assignments; delete from project_work_package_attempts`],
  ]) assert.deepEqual(await within(setup, reasons), [null, null], label);
  assert.deepEqual(await reasons(ids.foreign), ['task_unbound', 'task_unbound'], 'a task that is no assignment');
  // The server reads it; nobody else does.
  assert.equal(await within('set local role service_role', ready), null);
  assert.equal(await within('set local role service_role', () => condition(false)), null);
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(within(`set local role ${role}`, ready), /permission denied for function project_org_native_ready/, role);
    await assert.rejects(within(`set local role ${role}`, () => condition(false)), /permission denied for function project_org_native_condition/, role);
  }
});
