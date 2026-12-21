import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// A negative outcome reaches the manager responsible for it. This suite checks the migration's form and runs it, exactly
// as written, in an isolated PostgreSQL: the functions it changes in place are stubs that carry its anchors verbatim
// (two of them, the claim refusal and the management failure bound, are their real release definitions), and the
// functions it adds run on miniature tables against synthetic projects, missions, packages and contracts. The whole
// lifecycle on the release's own definitions is tests/negative-outcomes-lifecycle-postgres.test.mjs. No real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
const read = file => readFileSync(new URL(file, migrationDir), 'utf8');
const migrationName = files.filter(file => read(file).includes('create or replace function public.project_org_reopen_verified_package(')).at(-1);
const sql = migrationName ? read(migrationName) : '';
const definitionIn = (name, file) => {
  const text = read(file), start = text.indexOf(`create or replace function public.${name}(`);
  return start < 0 ? null : text.slice(start, text.indexOf('$function$;', start) + '$function$;'.length);
};
const newest = name => files.map(file => definitionIn(name, file)).filter(Boolean).at(-1);

// Every in-place patch: the function it reads, its marker, and each anchor with its replacement.
const unquote = text => text.replace(/''/g, "'");
const patches = [...sql.matchAll(/do \$patch\$\ndeclare body text:=pg_get_functiondef\('public\.([a-z_]+)\(([^)]*)\)'::regprocedure\);\nbegin\n if position\('((?:[^']|'')*)' in body\)>0 then return; end if;([\s\S]*?)\n execute body;\nend \$patch\$;/g)]
  .map(([, name, args, marker, block]) => ({name, args, marker: unquote(marker), edits: [...block.matchAll(/negative_outcome_replace\(body,\n?\$(a|r)\$([\s\S]*?)\$\1\$,\n?\$(a|r)\$([\s\S]*?)\$\3\$,\s*'([^']*)'\)/g)]
    .map(([, , anchor, , replacement, what]) => ({anchor, replacement, what}))}));
const RETURNS = {project_package_command: 'void', project_org_schedule_before_director_recovery: 'jsonb', finish_work_project_lifecycle: 'boolean',
  project_org_schedule: 'jsonb', project_org_schedule_hierarchy: 'jsonb', project_org_decide_before_director_recovery: 'boolean', project_smart_contract: 'uuid',
  finish_work_project: 'boolean', project_standing_resume: 'jsonb', control_work_project: 'jsonb', project_smart_assignment_guard: 'trigger'};
const REAL = ['mission_claim_refused', 'project_management_failures_since'];
const NEW = ['project_org_named_stop_kind(text)', 'project_org_lifecycle_mission(uuid)', 'project_org_management_state(uuid,uuid)',
  'project_org_mission_reopenable(uuid)', 'project_org_lifecycle_rerun_eligible(uuid)', 'project_org_attention(uuid)', 'project_org_manager_attention(uuid)',
  'project_org_lifecycle_job_stop(uuid,uuid)', 'project_org_independent_failure(uuid,text)', 'project_org_outcome_elsewhere(uuid,uuid)',
  'project_org_management_braked(uuid,uuid,uuid)', 'project_org_management_session_completed(uuid,jsonb)', 'project_org_return_assignment(uuid,text)',
  'project_org_package_repair_availability(uuid)', 'project_org_package_repair_capacity(uuid,uuid,jsonb)', 'project_org_reopen_verified_package(uuid,uuid,text)',
  'project_org_resource_correction_eligible(uuid)', 'project_org_attention_detail(uuid)', 'project_org_lifecycle_stop(uuid,uuid)',
  'project_org_work_window(uuid,uuid,uuid,uuid)', 'project_org_manager_exhausted(uuid,uuid,uuid)', 'project_org_line_hold(uuid)',
  'project_org_held_work(uuid)', 'project_org_claim_line(uuid)'];
const EXPIRED = 'Mission deadline reached. Inspect partial results; no new work will start.';
let sequence = 100;
const id = () => '60000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');

test('the migration patches thirteen live functions at exact anchors, adds twenty-four server functions, and changes no table, allowance or receipt', () => {
  assert.ok(migrationName, 'the negative outcome migration exists');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.equal(patches.length, 13, 'thirteen in-place patches');
  assert.equal(new Set(patches.map(p => p.name)).size, 13);
  for (const p of patches) {
    assert.ok(p.edits.length >= 1, p.name + ' has an anchor');
    for (const e of p.edits) {
      assert.ok(e.replacement.length > e.anchor.length, e.what + ' adds to the live statement');
      assert.equal(e.anchor.includes(p.marker), false, e.what + ': the marker is not already in the anchor');
      assert.ok(p.edits.map(x => x.replacement).join('\n').includes(p.marker), p.name + ': the patch writes its marker');
    }
  }
  assert.deepEqual([...sql.matchAll(/create or replace function public\.([a-z_]+\()/g)].map(m => m[1]).sort(), NEW.map(f => f.replace(/\(.*$/, '(')).sort());
  assert.deepEqual(patches.map(p => p.name).sort(), Object.keys(RETURNS).concat(REAL).sort(), 'every function changed in place');
  assert.doesNotMatch(sql, /\b(create|alter|drop|truncate)\s+table\b/i, 'no table is created or changed');
  assert.doesNotMatch(sql, /^\s*grant\s/im, 'privileges are granted only by the loop below');
  assert.match(sql, /execute format\('revoke all on function %s from public, anon, authenticated',f\);\n\s*execute format\('grant execute on function %s to service_role',f\);/);
  // The statements the migration adds: its own functions, and each replacement without the live statement it keeps.
  const added = patches.reduce((text, p) => p.edits.reduce((t, e) => t.replace('$a$' + e.anchor + '$a$', '')
    .replace(e.replacement, e.replacement.replace(e.anchor, '')), text), sql);
  const writes = new Set([...added.matchAll(/(?<!for )\b(insert into|update|delete from)\s+(?:public\.)?([a-z_]+)/gi)].map(m => m[2].toLowerCase()));
  assert.deepEqual([...writes].sort(), ['agent_missions', 'project_events', 'project_organization_nodes', 'project_work_packages', 'project_worker_contracts']);
  assert.doesNotMatch(sql, /(update|insert into|delete from)\s+(public\.)?(benchmark_budget|mission_calls|developer_standing|[a-z_]*approval|[a-z_]*receipt|[a-z_]*reservation)/i,
    'usage, reservation, settlement, approval and receipt records are never written');
  assert.doesNotMatch(sql, /token_limit\s*=|ceiling_microusd\s*=|max_cycles\s*=|max_attempts\s*=/, 'no token, cost, cycle or attempt limit is set');
  for (const text of ['create or replace function public.mission_claim_refused(p_job uuid,p_reason text)',
    'create or replace function public.project_standing_resume(p_project uuid', 'create table if not exists public.developer_standing_authorizations',
    'create or replace function public.developer_delivery_platform(', 'create or replace function public.create_work_project(',
    'create or replace function public.project_org_authorize('])
    assert.equal(sql.includes(text), false, 'other suites and the parallel release select their migrations by: ' + text);
});

// Miniature tables with the columns these functions read and write.
const TABLES = `
  create table work_projects(id uuid primary key, organization_version integer, status text not null default 'running', deadline timestamptz,
    objective text, clarifications text,
    phase text, milestone_index integer not null default 0, verified_sha text, approved_hash text, approval_hash text, cycles integer not null default 0,
    max_cycles integer not null default 8, max_missions integer not null default 30, token_allowance bigint not null default 0, preview jsonb, spec jsonb,
    active_mission_id uuid, lease uuid, lease_until timestamptz, detail text, provider_trial boolean not null default false);
  create table agent_missions(id uuid primary key, project_id uuid, project_kind text, status text not null default 'running', detail text, result text,
    deadline timestamptz, project_evidence jsonb, created_at timestamptz not null default clock_timestamp());
  create table mission_assignments(id uuid primary key, mission_id uuid not null, role text not null default 'work', job_key text not null default 'work',
    status text not null default 'queued', attempts integer not null default 0, lease uuid, lease_until timestamptz,
    available_at timestamptz not null default now(), result jsonb, detail text, created_at timestamptz not null default clock_timestamp());
  create table mission_calls(id uuid primary key default gen_random_uuid(), job_id uuid, status text, reserved_tokens bigint not null default 0, actual_tokens bigint);
  create table benchmark_budget_accounts(id uuid primary key, developer_task_id uuid);
  create table benchmark_budget_calls(id uuid primary key default gen_random_uuid(), account_id uuid, state text, reserved_tokens bigint not null default 0,
    actual_tokens bigint, legacy_mission_call_id uuid);
  create table agent_tasks(id uuid primary key);
  create table project_work_packages(id uuid primary key, project_id uuid, manager_id uuid, status text, scope_hash text, findings jsonb, evidence jsonb,
    deadline timestamptz, max_attempts integer not null default 2, token_limit bigint not null default 1000000, ceiling_microusd numeric not null default 1000000,
    created_at timestamptz not null default clock_timestamp());
  create table project_work_package_attempts(package_id uuid, attempt integer, mission_id uuid);
  create table project_package_completion_receipts(project_id uuid, package_id uuid);
  create table project_worker_contracts(id uuid primary key, project_id uuid, package_id uuid, work_id uuid, target_assignment uuid, manager_id uuid,
    worker_id uuid, role text, contract jsonb, max_assignments integer, token_limit bigint, deadline timestamptz, decision_assignment uuid);
  create table project_worker_admissions(id uuid primary key default gen_random_uuid(), contract_id uuid, assignment_id uuid);
  create table project_organization_nodes(id uuid primary key, project_id uuid, kind text, parent_id uuid, status text not null default 'active',
    tools text[] not null default '{}', deadline timestamptz, token_limit bigint not null default 0, decision_needed boolean not null default false,
    depth integer not null default 0, evidence jsonb, completion_submission jsonb);
  create table project_organization_assignments(assignment_id uuid, node_id uuid);
  create table project_organization_exceptions(id uuid primary key, project_id uuid, owner_id uuid, status text, reason text, resolution text);
  create table project_organization_plans(node_id uuid primary key, purpose text, updated_at timestamptz not null default clock_timestamp());
  create table project_organization_dependencies(project_id uuid, node_id uuid, depends_on uuid);
  create table project_runs(project_id uuid, kind text, milestone_index integer, binding jsonb, outcome jsonb);
  create table project_organization_work(id uuid primary key, project_id uuid, mission_id uuid, status text);
  create table project_organization_scope_grants(node_id uuid, scope_hash text, paths text[]);
  create table project_organization_closures(decision_id uuid primary key default gen_random_uuid(), project_id uuid, created_at timestamptz not null default clock_timestamp());
  create table project_events(id bigserial primary key, project_id uuid, event text, data jsonb, created_at timestamptz not null default clock_timestamp());
  create table deployed_acceptance_units(project_id uuid, purpose text, unit text, status text, head_sha text, deployment_id bigint, status_id bigint,
    result jsonb, primary key(project_id,purpose,unit));
  create function public.project_canonical(v jsonb) returns text language plpgsql immutable strict set search_path to 'public' as $function$ declare t text;begin
   if jsonb_typeof(v)='object' then select '{'||coalesce(string_agg(to_jsonb(key)::text||':'||project_canonical(value),',' order by key),'')||'}' into t from jsonb_each(v);return t;
   elsif jsonb_typeof(v)='array' then select '['||coalesce(string_agg(project_canonical(value),',' order by n),'')||']' into t from jsonb_array_elements(v) with ordinality e(value,n);return t;end if;return v::text;end $function$;
  create function public.project_provider_mode(p_project uuid) returns boolean language sql stable as $function$
   select coalesce((select provider_trial from public.work_projects where id=p_project),false) $function$;
  create function public.benchmark_effective_mission_deadline_benchmark(p_mission uuid) returns timestamptz language sql stable as $function$
   select deadline from public.agent_missions where id=p_mission $function$;
  create function public.project_org_package_completion_limit(p_project uuid,p_key text,p_original integer) returns integer language sql stable as $function$
   select p_original $function$;
  create function public.project_package_usage(p_package uuid) returns jsonb language sql stable as $function$
   select jsonb_build_object('tokens',0,'cost',0) $function$;
  create function public.project_worker_request_correction(p_target uuid) returns jsonb language sql stable as $function$
   select case when (select result->>'admissionDenied' from public.mission_assignments where id=p_target)='true'
    then jsonb_build_object('assignmentId',p_target) end $function$;
  create function public.project_management_context_preparation_failed(p_mission uuid) returns boolean language sql stable as $function$
   select coalesce((select project_evidence->>'contextPreparationFailed'='true' from public.agent_missions where id=p_mission),false) $function$;`;

// The functions this migration changes in place: stubs whose bodies carry each live anchor once, inside a comment,
// and the two real release definitions whose patched behaviour is exercised below.
function stubs({omit = null} = {}) {
  return patches.map(p => {
    if (REAL.includes(p.name)) return newest(p.name);
    const anchors = p.edits.filter(e => e.what !== omit).map(e => e.anchor);
    const extra = p.name === 'project_standing_resume' ? '\nusage_over_reservation\n' : '';
    return `create function public.${p.name}(${p.args}) returns ${RETURNS[p.name]} language plpgsql set search_path to 'public','pg_temp' as $function$
begin
/* The live statements this release changes:
${anchors.join('\n')}${extra}
*/
 return${RETURNS[p.name] === 'void' ? '' : ' null'};
end $function$;`;
  }).join('\n');
}

test('negative outcomes reach their managers within existing authority; the migration is a no-op the second time', {timeout: 240000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'negative-outcomes-pg-')), data = join(dir, 'data'), port = 55593;
  const run = (name, args) => {
    const result = spawnSync(join(bin, name), args, {encoding: 'utf8', timeout: 30000});
    assert.equal(result.status, 0, (result.stderr || result.error?.message || '') + (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : ''));
  };
  let started = false, client = null, other = null;
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    run('pg_ctl', ['-D', data, '-l', join(dir, 'log'), '-o', "-h 127.0.0.1 -k '' -p " + port, '-w', 'start']); started = true;
    client = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'postgres'});
    await client.connect();
    const q = (text, values = []) => client.query(text, values);
    const one = async (text, values = []) => (await q(text, values)).rows[0];
    const value = async (text, values = []) => Object.values(await one(text, values))[0];
    const json = v => JSON.stringify(v);
    const fingerprint = async c => (await c.query(`select p.oid::regprocedure::text f,md5(pg_get_functiondef(p.oid)) h from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1`)).rows.map(r => r.f + '|' + r.h).join('\n');
    await q('create role anon; create role authenticated; create role service_role;');

    // A stub without one anchor stops the migration and leaves every function as it was.
    await q('create database missing_anchor');
    other = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'missing_anchor'});
    await other.connect();
    await other.query(TABLES); await other.query(stubs({omit: 'project_org_schedule direct shape'}));
    const untouched = await fingerprint(other);
    await assert.rejects(other.query(sql), /Live definition changed: anchor project_org_schedule direct shape is not present exactly once/);
    await other.query('rollback');
    assert.equal(await fingerprint(other), untouched, 'nothing is changed when one live definition differs');
    await other.end(); other = null;

    await q(TABLES); await q(stubs());
    const before = await fingerprint(client);
    await q(sql);
    const once = await fingerprint(client);
    // The runner applies every file in its own session.
    const again = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'postgres'});
    await again.connect();
    try { await again.query(sql); } finally { await again.end(); }
    assert.equal(await fingerprint(client), once, 'the second application changes nothing');
    const changed = once.split('\n').filter(line => !before.split('\n').includes(line));
    assert.equal(changed.length, 37, 'twenty-four functions are added and thirteen are changed');
    for (const p of patches) {
      const body = await value(`select pg_get_functiondef(to_regprocedure($1))`, [`public.${p.name}(${p.args})`]);
      for (const e of p.edits) assert.equal(body.split(e.replacement).length - 1, 1, e.what + ' is applied once');
    }
    for (const f of NEW) {
      assert.equal(await value(`select has_function_privilege('service_role',$1,'execute')`, ['public.' + f]), true, f);
      for (const role of ['anon', 'authenticated']) assert.equal(await value(`select has_function_privilege($2,$1,'execute')`, ['public.' + f, role]), false, f + ' ' + role);
    }

    // A project at its final assessment of the verified head, with the accepted package that carries that head.
    const head = 'd'.repeat(40), scope = 'b'.repeat(64);
    const spec = {milestones: [{title: 'Board'}, {title: 'Reset'}], finalContract: {scenarios: [{name: 'Move token'}, {name: 'Reset board'}]}};
    const project = async ({phase = 'assessment', organization = 1, mission = null, preview = {headSha: head, browserAcceptance: {passed: true}}, cycles = 1} = {}) => {
      const p = id(), lease = id();
      await q(`insert into work_projects(id,organization_version,status,deadline,phase,milestone_index,verified_sha,approved_hash,approval_hash,cycles,preview,spec,
        active_mission_id,lease,lease_until) values($1,$2,'running',now()+interval '2 days',$3,2,$4,$5,$5,$6,$7,$8,$9,$10,now()+interval '5 minutes')`,
        [p, organization, phase, head, scope, cycles, json(preview), json(spec), mission, lease]);
      // The development run that produced the verified head under the approved scope.
      await q(`insert into project_runs values($1,'development',1,$2,$3)`, [p, json({scopeHash: scope}), json({head})]);
      return {p, lease};
    };
    const node = async (p, kind, parent = null, deadline = "now()+interval '2 days'") => {
      const n = id(); await q(`insert into project_organization_nodes(id,project_id,kind,parent_id,deadline) values($1,$2,$3,$4,${deadline})`, [n, p, kind, parent]); return n;
    };
    const mission = async (p, kind, status, detail = null, deadline = "now()+interval '1 day'", evidence = null) => {
      const m = id(); await q(`insert into agent_missions(id,project_id,project_kind,status,detail,deadline,project_evidence) values($1,$2,$3,$4,$5,${deadline},$6)`,
        [m, p, kind, status, detail, evidence && json(evidence)]); return m;
    };
    const job = async (m, role, status, result = null, detail = null) => {
      const j = id(); await q(`insert into mission_assignments(id,mission_id,role,job_key,status,result,detail) values($1,$2,$3,$3,$4,$5,$6)`,
        [j, m, role, status, result && json(result), detail]); return j;
    };
    const events = async (p, event) => (await q(`select data from project_events where project_id=$1 and event=$2 order by id`, [p, event])).rows.map(r => r.data);
    const reopen = (p, lease, source) => one(`select public.project_org_reopen_verified_package($1,$2,$3) r`, [p, lease, source]);
    const failure = (p, source) => value(`select public.project_org_independent_failure($1,$2)`, [p, source]);
    const review = {verdict: 'changes_requested', checks: [{id: 'R1', passed: true, evidence: 'Moves work'},
      {id: 'R2', passed: false, evidence: 'Reset keeps the previous position'}, {id: 'R3', passed: false}]};

    const assessment = id();
    const final = await project({mission: assessment});
    await q(`insert into agent_missions(id,project_id,project_kind,status,deadline) values($1,$2,'assessment','blocked',now()+interval '1 day')`, [assessment, final.p]);
    await job(assessment, 'review', 'completed', review);
    const director = await node(final.p, 'project_director');
    const pkg = id(), development = await mission(final.p, 'development', 'completed');
    await q(`insert into project_work_packages(id,project_id,manager_id,status,scope_hash,evidence,deadline) values($1,$2,$3,'accepted',$4,$5,now()+interval '2 days')`,
      [pkg, final.p, director, scope, json({head})]);
    await q(`insert into project_work_package_attempts values($1,1,$2)`, [pkg, development]);
    const failed = ['R2: Reset keeps the previous position', 'R3: Failed acceptance check'];

    await assert.rejects(reopen(final.p, id(), 'assessment_review'), /Project lease required/);
    await assert.rejects(reopen(final.p, final.lease, 'owner_opinion'), /Unknown independent failure source/);
    assert.deepEqual(await failure(final.p, 'assessment_review'), {source: 'assessment_review', phase: 'assessment', missionId: assessment, head,
      findings: failed, packageId: pkg, managerId: director, limit: null}, 'the findings are the failed checks of the stored review, derived here');
    assert.equal(await failure(final.p, 'deployed_browser'), null, 'an assessment is not a deployed check');
    const opened = await reopen(final.p, final.lease, 'assessment_review');
    assert.deepEqual(opened.r, {reopened: true, packageId: pkg, managerId: director});
    const reopened = await one(`select status,findings,evidence from project_work_packages where id=$1`, [pkg]);
    assert.equal(reopened.status, 'rejected'); assert.deepEqual(reopened.findings, failed);
    assert.deepEqual({...reopened.evidence.independentFailure, at: undefined}, {source: 'assessment_review', phase: 'assessment', missionId: assessment, head,
      findings: failed, priorStatus: 'accepted', at: undefined});
    assert.equal(await value(`select decision_needed from project_organization_nodes where id=$1`, [director]), true, 'the package manager is asked');
    assert.equal((await events(final.p, 'package_reopened_by_independent_failure')).length, 1);
    assert.equal((await events(final.p, 'package_reopened_by_independent_failure'))[0].paidInference, 0);
    assert.deepEqual((await events(final.p, 'package_reopened_by_independent_failure'))[0].reactivated, [], 'an active line is left as it is');
    assert.deepEqual(await one(`select cycles,(select count(*)::int from project_work_package_attempts where package_id=$2) attempts from work_projects where id=$1`, [final.p, pkg]),
      {cycles: 1, attempts: 1}, 'the reopen spends no cycle and no attempt');
    assert.equal((await reopen(final.p, final.lease, 'assessment_review')).r.recorded, true, 'the same failure returns its record');
    assert.equal((await events(final.p, 'package_reopened_by_independent_failure')).length, 1);
    assert.equal(await failure(final.p, 'assessment_review'), null, 'a failure reopens its package once');

    // What is not a verified failure of one accepted package reopens nothing; the limit is recorded once.
    const UNVERIFIED = 'the failure could not be verified against its stored result';
    for (const [name, change, outcome] of [
      ['a legacy project', p => q(`update work_projects set organization_version=null where id=$1`, [p]), /belongs to organization projects/],
      ['a provider-account trial', p => q(`update work_projects set provider_trial=true where id=$1`, [p]), /belongs to organization projects/],
      ['no accepted package at the head', () => Promise.resolve(), 'no single accepted package carries the verified head'],
      ['an approved review', (p, m) => q(`update mission_assignments set result=jsonb_set(result,'{verdict}','"approved"') where mission_id=$1`, [m]), UNVERIFIED],
      ['a failed lifecycle job', (p, m) => job(m, 'compose', 'failed'), UNVERIFIED],
      ['another head on the preview', p => q(`update work_projects set preview=jsonb_set(preview,'{headSha}',to_jsonb(repeat('e',40))) where id=$1`, [p]), UNVERIFIED],
      ['no development run of the head', p => q(`delete from project_runs where project_id=$1`, [p]), UNVERIFIED],
      ['a scope that is not approved', p => q(`update work_projects set approval_hash=repeat('c',64) where id=$1`, [p]), UNVERIFIED],
      ['a preview whose browser acceptance did not pass', p => q(`update work_projects set preview=preview-'browserAcceptance' where id=$1`, [p]), UNVERIFIED],
      ['two accepted packages carry the head', async p => {
        for (let n = 0; n < 2; n++) await q(`insert into project_work_packages(id,project_id,manager_id,status,scope_hash,evidence,deadline) values($1,$2,$3,'accepted',$4,$5,now()+interval '2 days')`,
          [id(), p, director, scope, json({head})]);
        const f = await failure(p, 'assessment_review');
        assert.deepEqual([f.packageId, f.managerId, f.limit], [null, null, 'no single accepted package carries the verified head'], 'no package is chosen among several');
      }, 'no single accepted package carries the verified head'],
    ]) {
      const blocked = id(), x = await project({mission: blocked});
      await q(`insert into agent_missions(id,project_id,project_kind,status) values($1,$2,'assessment','blocked')`, [blocked, x.p]);
      await job(blocked, 'review', 'completed', review);
      await change(x.p, blocked);
      if (outcome instanceof RegExp) { await assert.rejects(reopen(x.p, x.lease, 'assessment_review'), outcome, name); continue; }
      assert.deepEqual((await reopen(x.p, x.lease, 'assessment_review')).r, {reopened: false, limit: outcome}, name);
      await reopen(x.p, x.lease, 'assessment_review');
      const recorded = await events(x.p, 'package_repair_unavailable');
      assert.equal(recorded.length, 1, name + ' is recorded once');
      assert.equal(recorded[0].limit, outcome); assert.equal(recorded[0].packageId, null); assert.equal(recorded[0].paidInference, 0);
    }

    // At most twenty findings, in the order the review records its checks.
    const many = id(), crowded = await project({mission: many});
    await q(`insert into agent_missions(id,project_id,project_kind,status) values($1,$2,'assessment','blocked')`, [many, crowded.p]);
    await job(many, 'review', 'completed', {verdict: 'changes_requested', checks: Array.from({length: 25}, (_, i) => ({id: 'C' + (i + 1), passed: false, evidence: 'Check ' + (i + 1) + ' failed'}))});
    const bounded = (await failure(crowded.p, 'assessment_review')).findings;
    assert.equal(bounded.length, 20); assert.equal(bounded[0], 'C1: Check 1 failed'); assert.equal(bounded[19], 'C20: Check 20 failed');

    // A failed deployed browser check, verified against the stored deployed acceptance of the verified head.
    const deployed = await project({phase: 'browser_check', preview: {headSha: head, deploymentId: 11, statusId: 12}});
    const deliveryManager = await node(deployed.p, 'project_director'), deployedPackage = id();
    await q(`insert into project_work_packages(id,project_id,manager_id,status,scope_hash,evidence,deadline) values($1,$2,$3,'accepted',$4,$5,now()+interval '2 days')`,
      [deployedPackage, deployed.p, deliveryManager, scope, json({head})]);
    const unit = (u, result, status = 'complete', headSha = head) => q(`insert into deployed_acceptance_units values($1,'browser_check',$2,$3,$4,11,12,$5)
      on conflict(project_id,purpose,unit) do update set status=excluded.status,head_sha=excluded.head_sha,result=excluded.result`, [deployed.p, u, status, headSha, json(result)]);
    const deployedFailure = async () => (await failure(deployed.p, 'deployed_browser'))?.findings ?? null;
    assert.equal(await deployedFailure(), null, 'no stored scenario result');
    await unit('scenario-matrix:desktop:0', {check: {name: 'Move token', passed: true, detail: 'Moved'}});
    await unit('scenario-matrix:desktop:1', {check: {name: 'Reset board', passed: false, detail: 'Expected Ready'}}, 'pending');
    assert.equal(await deployedFailure(), null, 'a result that is not complete');
    await unit('scenario-matrix:desktop:1', {check: {name: 'Reset board', passed: false, detail: 'Expected Ready'}});
    await unit('scenario-matrix:mobile:0', {check: {name: 'Move token', passed: true, detail: 'Moved'}});
    assert.equal(await deployedFailure(), null, 'every scenario of every profile that ran is stored');
    await unit('scenario-matrix:mobile:1', {check: {name: 'Reset board', passed: true, detail: 'Ready'}});
    assert.deepEqual(await deployedFailure(), ['Reset board: desktop: Expected Ready'], 'one finding per failed scenario, naming each profile that failed');
    await unit('scenario-matrix:mobile:0', {check: {name: 'Move token', passed: true, detail: 'Moved'}}, 'complete', 'e'.repeat(40));
    assert.equal(await deployedFailure(), null, 'a result of another head');
    await unit('scenario-matrix:mobile:0', {check: {name: 'Move token', passed: true, detail: 'Moved'}});
    await unit('scenario-matrix:desktop:1', {check: {name: 'Reset board', passed: false, detail: 'Expected Ready. '.repeat(400)}});
    const [long] = await deployedFailure();
    assert.equal(long.length, 2000); assert.ok(long.endsWith(' [truncated]'), 'each finding is bounded');
    await unit('scenario-matrix:desktop:1', {check: {name: 'Reset board', passed: false, detail: 'Expected Ready'}});
    await unit('visual:mobile', {id: 'mobile', passed: false, issues: [{element: 'controls', detail: 'Empty controls have no visible fill'}]});
    const deployedFindings = ['Move token: Rendered visual acceptance failed: mobile controls: Empty controls have no visible fill', 'Reset board: desktop: Expected Ready'];
    assert.deepEqual(await deployedFailure(), deployedFindings, 'a failed rendered capture is reported on the first scenario, as the check reports it');
    assert.equal((await reopen(deployed.p, deployed.lease, 'deployed_browser')).r.reopened, true);
    assert.deepEqual(await one(`select status,findings from project_work_packages where id=$1`, [deployedPackage]), {status: 'rejected', findings: deployedFindings});

    // One bounded repair within what the package authorises.
    const worker = await node(final.p, 'worker', director);
    const contract = id(), admitted = await job(development, 'development', 'completed');
    const terms = deadline => ({objective: 'Repair the board', estimate: {seconds: 1800, tokens: 1000}, maxAssignments: 1, deadline});
    await q(`insert into project_worker_contracts(id,project_id,package_id,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$5,'development',$6,1,100000,now()+interval '1 hour')`, [contract, final.p, pkg, director, worker, json(terms('in one hour'))]);
    await q(`insert into project_worker_admissions(contract_id,assignment_id) values($1,$2)`, [contract, admitted]);
    await q(`insert into mission_calls(job_id,status,reserved_tokens,actual_tokens) values($1,'completed',20000,20000)`, [admitted]);
    const availability = async () => (await one(`select public.project_org_package_repair_availability($1) a`, [pkg])).a;
    let a = await availability();
    assert.equal(a.available, true, a.limit); assert.equal(a.attempts, 1); assert.equal(a.attemptLimit, 2);
    assert.deepEqual({...a.contracts[0], contractId: undefined, contractHash: undefined, deadline: undefined, latestDeadline: undefined, remainingSeconds: undefined},
      {role: 'development', admissions: 1, assignmentLimit: 1, packageAttemptLimit: 2, estimateSeconds: 1800, deadlineRequired: false, estimateTokens: 1000,
        usedTokens: 20000, tokenLimit: 100000, contractId: undefined, contractHash: undefined, deadline: undefined, latestDeadline: undefined, remainingSeconds: undefined});
    const decision = id(), capacity = (request = null) => one(`select public.project_org_package_repair_capacity($1,$2,$3::jsonb) r`, [pkg, decision, request && json(request)]);
    const amended = await capacity();
    assert.deepEqual(amended.r.map(x => [x.role, x.maxAssignments]), [['development', 2]]);
    assert.deepEqual(await one(`select max_assignments,token_limit,contract->'maxAssignments' terms,decision_assignment from project_worker_contracts where id=$1`, [contract]),
      {max_assignments: 2, token_limit: '100000', terms: 2, decision_assignment: decision}, 'one more assignment; tokens unchanged');
    assert.equal((await events(final.p, 'worker_resource_amended')).filter(e => e.kind === 'package-repair-capacity-v1').length, 1);
    assert.deepEqual((await capacity()).r, [], 'an assignment left within the limit needs no change');

    await q(`update project_work_packages set deadline=now()+interval '10 minutes' where id=$1`, [pkg]);
    a = await availability();
    assert.equal(a.available, false, 'even the latest deadline the package allows cannot hold the estimate');
    assert.equal(a.limit, 'the development contract window cannot hold one more assignment');
    await q(`update project_work_packages set deadline=now()+interval '2 days' where id=$1`, [pkg]);
    await q(`update project_worker_contracts set deadline=now()+interval '10 minutes' where id=$1`, [contract]);
    a = await availability();
    assert.equal(a.available, true, 'a later deadline within the limits can hold it');
    assert.equal(a.contracts[0].deadlineRequired, true);
    await assert.rejects(capacity(), /Bounded package repair unavailable: the development contract window cannot hold one more assignment/);
    const contractHash = await value(`select encode(sha256(convert_to(project_canonical(contract),'UTF8')),'hex') from project_worker_contracts where id=$1`, [contract]);
    const later = await value(`select (now()+interval '3 hours')::text`);
    await assert.rejects(capacity({development: {expectedContractHash: contractHash, deadline: await value(`select (now()+interval '3 days')::text`)}}),
      /capacity deadline must match the current contract and lie between/, 'never beyond the package, worker, manager or project deadline');
    await assert.rejects(capacity({development: {expectedContractHash: 'f'.repeat(64), deadline: later}}), /capacity deadline must match the current contract/);
    await assert.rejects(capacity({review: {expectedContractHash: contractHash, deadline: later}}), /must name role contracts of the package/);
    await assert.rejects(capacity({development: {expectedContractHash: contractHash, deadline: later, tokens: 5}}), /must name role contracts of the package/);
    await capacity({development: {expectedContractHash: contractHash, deadline: later}});
    assert.equal(await value(`select deadline=$2::timestamptz from project_worker_contracts where id=$1`, [contract, later]), true, 'a later deadline within the limits');
    assert.equal((await availability()).available, true);
    await q(`insert into mission_calls(job_id,status,reserved_tokens,actual_tokens) values($1,'completed',79500,79500)`, [admitted]);
    assert.equal((await availability()).limit, 'the development contract has no token authority for one more assignment');
    await assert.rejects(capacity(), /no token authority for one more assignment/, 'cumulative tokens are never raised');
    await q(`delete from mission_calls where job_id=$1 and actual_tokens=79500`, [admitted]);
    await q(`insert into project_work_package_attempts values($1,2,$2)`, [pkg, development]);
    assert.equal((await availability()).limit, 'the package attempt limit is reached');
    await q(`delete from project_work_package_attempts where package_id=$1 and attempt=2`, [pkg]);
    assert.equal(await value(`select token_limit from project_worker_contracts where id=$1`, [contract]), '100000');

    // A failed contracted lifecycle job whose calls are settled has one bounded rerun.
    const lifecycle = await project({phase: 'research'}), manager = await node(lifecycle.p, 'project_director');
    const research = await mission(lifecycle.p, 'research', 'blocked', 'A worker failed');
    const compose = await job(research, 'compose', 'failed', {detail: 'Provider request timed out'}, 'Provider request timed out');
    const composeContract = id();
    await q(`insert into project_worker_contracts(id,project_id,target_assignment,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$4,'compose',$5,1,5000,now()+interval '1 day')`, [composeContract, lifecycle.p, compose, manager, json({estimate: {seconds: 60, tokens: 1000}})]);
    await q(`insert into project_worker_admissions(contract_id,assignment_id) values($1,$2)`, [composeContract, compose]);
    await q(`insert into mission_calls(job_id,status,reserved_tokens,actual_tokens) values($1,'completed',1000,800)`, [compose]);
    const eligible = () => value(`select public.project_org_lifecycle_rerun_eligible($1)`, [compose]);
    const attention = async m => (await q(`select manager_id,assignment_id,reason from public.project_org_attention($1) order by reason`, [m])).rows;
    assert.equal(await eligible(), true);
    await q(`delete from project_worker_admissions where assignment_id=$1`, [compose]);
    assert.equal(await eligible(), false, 'only a job its contract admitted');
    await q(`insert into project_worker_admissions(contract_id,assignment_id) values($1,$2)`, [composeContract, compose]);
    assert.equal(await eligible(), true);
    assert.deepEqual(await attention(research), [{manager_id: manager, assignment_id: compose, reason: 'lifecycle_rerun'}]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true);
    await q(`insert into mission_calls(job_id,status,reserved_tokens) values($1,'reserved',1000)`, [compose]);
    assert.equal(await eligible(), false, 'an unsettled call');
    await q(`delete from mission_calls where job_id=$1 and status='reserved'`, [compose]);
    for (const detail of ['SMART authority changed or expired', 'Verified authorized management model and pricing required']) {
      await q(`update mission_assignments set detail=$2 where id=$1`, [compose, detail]);
      assert.equal(await eligible(), false, detail);
    }
    await q(`update mission_assignments set detail='Provider request timed out' where id=$1`, [compose]);
    assert.equal(await eligible(), true);
    // Work no deadline within its reporting line and the project can hold is offered to nobody, and names why.
    const detail = async m => (await q(`select manager_id,assignment_id,reason,window_limit,exhausted from public.project_org_attention_detail($1) order by reason`, [m])).rows;
    const lifecycleStop = m => value(`select public.project_org_lifecycle_stop($1,$2)`, [lifecycle.p, m]);
    assert.equal(await lifecycleStop(research), null, 'its manager decides it');
    await q(`update project_organization_nodes set deadline=now()+interval '30 seconds' where id=$1`, [manager]);
    const [limited] = await detail(research);
    assert.match(limited.window_limit, /^the compose assignment needs 60 seconds and the deadlines of its reporting line and of the project leave (29|30)$/);
    assert.deepEqual(await attention(research), [], 'offered to nobody');
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), false);
    assert.equal(await lifecycleStop(research), 'Worker window unavailable within its bounded authority: ' + limited.window_limit
      + '. No management session was started; saved work and usage records are retained.');
    assert.equal(await value(`select public.project_org_named_stop_kind($1)`, [await lifecycleStop(research)]), 'window_unavailable');
    assert.equal(await value(`select public.project_org_outcome_elsewhere($1,$2)`, [lifecycle.p, research]), true,
      'its named stop decides it, not the Project Director');
    await q(`update project_organization_nodes set deadline=now()+interval '2 days' where id=$1`, [manager]);
    await q(`update work_projects set deadline=now()+interval '30 seconds' where id=$1`, [lifecycle.p]);
    assert.match((await detail(research))[0].window_limit, /^the compose assignment needs 60 seconds/, 'nor the project deadline');
    await q(`update work_projects set deadline=now()+interval '2 days' where id=$1`, [lifecycle.p]);
    // A manager whose sessions failed twice is not asked again by this attention; its work stays listed, so the
    // scheduler's lifecycle stop does not apply while the parent the release escalates to decides.
    const session = (status, node = manager) => mission(lifecycle.p, 'management', status, null, "now()+interval '1 day'", {organizationNodeId: node});
    const failedSessions = [await session('blocked'), await session('running')];
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true, 'a session still running is no failure');
    await q(`update agent_missions set status='stopped' where id=$1`, [failedSessions[1]]);
    assert.deepEqual((await detail(research)).map(a => [a.reason, a.window_limit, a.exhausted]), [['lifecycle_rerun', null, true]]);
    assert.deepEqual(await attention(research), [{manager_id: manager, assignment_id: compose, reason: 'lifecycle_rerun'}]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), false);
    assert.equal(await lifecycleStop(research), null);
    await q(`update agent_missions set project_evidence=project_evidence||'{"contextPreparationFailed":true}' where id=$1`, [failedSessions[1]]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true, 'a session whose evidence could not be prepared is no failure');
    await q(`update agent_missions set project_evidence=project_evidence-'contextPreparationFailed' where id=$1`, [failedSessions[1]]);
    await q(`update work_projects set provider_trial=true where id=$1`, [lifecycle.p]);
    assert.equal((await detail(research)).length, 0, 'a provider-account trial has no lifecycle rerun');
    await q(`update work_projects set provider_trial=false where id=$1`, [lifecycle.p]);
    await q(`insert into project_events(project_id,event,data) values($1,'resume',$2)`,
      [lifecycle.p, json({recovery: 'unstarted-research-commissioning', managerId: manager, checkpointMissionId: research})]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true, 'only failures after the recovery resume count');
    await q(`update agent_missions set created_at=clock_timestamp() where id=$1`, [failedSessions[0]]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), false, 'after a recovery resume one failure is the bound');
    await q(`delete from project_events where project_id=$1 and event='resume'`, [lifecycle.p]);
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), false);
    const completedSession = await session('completed');
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true, 'a later completed session restarts the bound');
    await q(`delete from agent_missions where id=any($1::uuid[])`, [[...failedSessions, completedSession]]);
    const otherManager = await node(lifecycle.p, 'manager', manager);
    const otherSessions = [await session('blocked', otherManager), await session('stopped', otherManager)];
    assert.equal(await value(`select public.project_org_manager_attention($1)`, [research]), true, 'only its own sessions count');
    await q(`delete from agent_missions where id=any($1::uuid[])`, [otherSessions]);
    await q(`delete from project_organization_nodes where id=$1`, [otherManager]);
    await q(`insert into project_events(project_id,event,data) values($1,'worker_resource_amended',$2)`, [lifecycle.p, json({kind: 'lifecycle-rerun-v1', assignmentId: compose})]);
    assert.equal(await eligible(), false, 'one rerun per assignment');
    assert.deepEqual(await attention(research), []);
    assert.equal(await lifecycleStop(research), 'The research worker failed before its result could be verified: Provider request timed out'
      + '. Prior work and charges remain saved; this is not evidence that the implementation needs another coding job.', 'its rerun is used');
    await q(`update agent_missions set status='running' where id=$1`, [research]);
    assert.equal(await lifecycleStop(research), null, 'only a stopped mission');
    await q(`update agent_missions set status='blocked' where id=$1`, [research]);
    const question = await job(research, 'plan', 'completed', {clarification: {essential: true, question: 'Which board size?'}});
    await q(`update work_projects set approved_hash=null where id=$1`, [lifecycle.p]);
    assert.equal(await lifecycleStop(research), null, 'an essential clarification before scope approval goes to the owner first');
    await q(`update work_projects set approved_hash=$2 where id=$1`, [lifecycle.p, scope]);
    assert.notEqual(await lifecycleStop(research), null);
    await q(`delete from mission_assignments where id=$1`, [question]);

    // A failed job that the existing resource correction repairs goes to the manager of its contract: a request
    // refused at admission with its measured shortfall, or a research job stopped by its own SMART authority before any call.
    const corrected = () => value(`select public.project_org_resource_correction_eligible($1)`, [compose]);
    assert.equal(await corrected(), false, 'a provider failure is not a resource shortfall');
    await q(`update mission_assignments set result='{"admissionDenied":true}' where id=$1`, [compose]);
    assert.equal(await corrected(), true);
    assert.deepEqual(await attention(research), [{manager_id: manager, assignment_id: compose, reason: 'resource_correction'}]);
    assert.equal(await lifecycleStop(research), null);
    const SMART = 'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}';
    const sources = await job(research, 'work', 'failed', {detail: SMART}, SMART);
    await q(`insert into project_worker_contracts(id,project_id,target_assignment,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$4,'work',$5,1,20000,now()+interval '1 day')`, [id(), lifecycle.p, sources, manager, json({estimate: {seconds: 60, tokens: 15000}})]);
    const localSmart = () => value(`select public.project_org_resource_correction_eligible($1)`, [sources]);
    assert.equal(await localSmart(), true);
    // Each guard holds on its own: an organization project that runs within its deadline outside a provider-account
    // trial, a stopped mission of its current lifecycle phase that is not stopped for good, and a lifecycle role.
    for (const [what, change, restore] of [
      ['a provider-account trial', [`update work_projects set provider_trial=true where id=$1`], [`update work_projects set provider_trial=false where id=$1`]],
      ['a legacy project', [`update work_projects set organization_version=null where id=$1`], [`update work_projects set organization_version=1 where id=$1`]],
      ['a blocked project', [`update work_projects set status='blocked' where id=$1`], [`update work_projects set status='running' where id=$1`]],
      ['a project past its deadline', [`update work_projects set deadline=now()-interval '1 minute' where id=$1`],
        [`update work_projects set deadline=now()+interval '2 days' where id=$1`]],
      ['a mission of another phase', [`update work_projects set phase='specification' where id=$1`], [`update work_projects set phase='research' where id=$1`]],
      ['a mission that is no lifecycle phase', [`update work_projects set phase='development' where id=$1`,
        `update agent_missions set project_kind='development' where project_id=$1 and id=$2`],
      [`update work_projects set phase='research' where id=$1`, `update agent_missions set project_kind='research' where project_id=$1 and id=$2`]],
      ['a stopped mission', [`update agent_missions set status='stopped' where project_id=$1 and id=$2`],
        [`update agent_missions set status='blocked' where project_id=$1 and id=$2`]],
      ['a completed mission', [`update agent_missions set status='completed' where project_id=$1 and id=$2`],
        [`update agent_missions set status='blocked' where project_id=$1 and id=$2`]],
    ]) {
      for (const statement of change) await q(statement, statement.includes('$2') ? [lifecycle.p, research] : [lifecycle.p]);
      assert.equal(await localSmart(), false, 'not for ' + what);
      for (const statement of restore) await q(statement, statement.includes('$2') ? [lifecycle.p, research] : [lifecycle.p]);
      assert.equal(await localSmart(), true, what + ' restored');
    }
    // A request refused at admission is corrected only for a lifecycle role, never for a coding job.
    const coding = await job(research, 'development', 'failed', {admissionDenied: true}, 'No eligible model request fits the remaining mission allowance.');
    await q(`insert into project_worker_contracts(id,project_id,target_assignment,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$4,'development',$5,1,20000,now()+interval '1 day')`, [id(), lifecycle.p, coding, manager, json({estimate: {seconds: 60, tokens: 15000}})]);
    const codingCorrected = () => value(`select public.project_org_resource_correction_eligible($1)`, [coding]);
    assert.equal(await codingCorrected(), false, 'not for a development job');
    await q(`update mission_assignments set role='review' where id=$1`, [coding]);
    assert.equal(await codingCorrected(), true, 'a lifecycle role refused at admission is corrected');
    await q(`delete from mission_assignments where id=$1`, [coding]);
    await q(`delete from project_worker_contracts where target_assignment=$1`, [coding]);
    await q(`insert into mission_calls(job_id,status,reserved_tokens,actual_tokens) values($1,'completed',1000,800)`, [sources]);
    assert.equal(await localSmart(), false, 'only before any call');
    await q(`delete from mission_calls where job_id=$1`, [sources]);
    await q(`update mission_assignments set result='{"detail":"SMART cumulative token authority exhausted"}' where id=$1`, [sources]);
    assert.equal(await localSmart(), false, 'only the exact local failure the worker records');
    await q(`update mission_assignments set result=$2,role='compose' where id=$1`, [sources, json({detail: SMART})]);
    assert.equal(await localSmart(), false, 'only for its own work assignment');
    await q(`update mission_assignments set role='work' where id=$1`, [sources]);
    await q(`update project_worker_contracts set package_id=$2 where target_assignment=$1`, [sources, id()]);
    assert.equal(await localSmart(), false, 'a package contract is repaired by its package');
    await q(`delete from mission_assignments where id=$1`, [sources]);
    await q(`delete from project_worker_contracts where target_assignment=$1`, [sources]);
    await q(`update mission_assignments set result=$2 where id=$1`, [compose, json({detail: 'Provider request timed out'})]);
    assert.deepEqual(await attention(research), []);

    // A lifecycle mission stopped only by its own window, with unexecuted work, waits for its manager.
    const windowed = await project({phase: 'specification'}), specManager = await node(windowed.p, 'project_director');
    const specWorker = await node(windowed.p, 'worker', specManager);
    const spec1 = await mission(windowed.p, 'specification', 'blocked', EXPIRED, "now()-interval '1 minute'");
    const queued = await job(spec1, 'compose', 'queued');
    await q(`insert into project_organization_assignments values($1,$2)`, [queued, specWorker]);
    const reopenable = () => value(`select public.project_org_mission_reopenable($1)`, [spec1]);
    assert.equal(await reopenable(), true);
    await q(`update agent_missions set deadline=now()+interval '1 hour' where id=$1`, [spec1]);
    assert.equal(await reopenable(), false, 'only a window that has ended');
    await q(`update agent_missions set deadline=now()-interval '1 minute' where id=$1`, [spec1]);
    assert.deepEqual(await attention(spec1), [{manager_id: specManager, assignment_id: queued, reason: 'expired_window'}]);
    // Its unexecuted work, as an amendment authorizes it: queued, or awaiting approval.
    await q(`update mission_assignments set status='awaiting_approval' where id=$1`, [queued]);
    assert.deepEqual(await attention(spec1), [{manager_id: specManager, assignment_id: queued, reason: 'expired_window'}], 'awaiting approval');
    await q(`update mission_assignments set status='queued' where id=$1`, [queued]);
    // Work no deadline can hold is offered to nobody; while other work of the mission can be decided there is no stop.
    const distant = await job(spec1, 'review', 'queued');
    await q(`insert into project_worker_contracts(id,project_id,target_assignment,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$5,'review',$6,1,5000,now()-interval '1 minute')`, [id(), windowed.p, distant, specManager, specWorker, json({estimate: {seconds: 7200, tokens: 1000}})]);
    await q(`update project_organization_nodes set deadline=now()+interval '1 hour' where id=$1`, [specWorker]);
    const windowStop = () => value(`select public.project_org_lifecycle_stop($1,$2)`, [windowed.p, spec1]);
    assert.deepEqual(await attention(spec1), [{manager_id: specManager, assignment_id: queued, reason: 'expired_window'}]);
    assert.equal(await windowStop(), null, 'while any of its work can be decided');
    await q(`update mission_assignments set status='completed' where id=$1`, [queued]);
    assert.match(await windowStop(), /^Worker window unavailable within its bounded authority: the review assignment needs 7200 seconds and the deadlines of its reporting line and of the project leave 3[0-9]{3}\. No management session was started; saved work and usage records are retained\.$/);
    await q(`update mission_assignments set status='queued' where id=$1`, [queued]);
    await q(`delete from project_worker_contracts where target_assignment=$1`, [distant]);
    await q(`delete from mission_assignments where id=$1`, [distant]);
    await q(`update project_organization_nodes set deadline=now()+interval '2 days' where id=$1`, [specWorker]);
    const failedJob = await job(spec1, 'plan', 'failed');
    assert.equal(await reopenable(), false, 'a failed job is decided by its rerun, not by a reopen');
    await q(`delete from mission_assignments where id=$1`, [failedJob]);
    await q(`update work_projects set deadline=now()-interval '1 minute' where id=$1`, [windowed.p]);
    assert.equal(await reopenable(), false, 'never beyond the project deadline');
    await q(`update work_projects set deadline=now()+interval '1 day' where id=$1`, [windowed.p]);
    await q(`update agent_missions set detail='Stopped by the owner' where id=$1`, [spec1]);
    assert.equal(await reopenable(), false, 'only a stop by its own window');

    // A refused contracted assignment is returned to its manager once (the claim refusal is the real release definition).
    const refusedMission = await mission(lifecycle.p, 'research', 'running');
    const plan = await job(refusedMission, 'plan', 'queued'), planContract = id();
    await q(`insert into project_worker_contracts(id,project_id,target_assignment,manager_id,worker_id,role,contract,max_assignments,token_limit,deadline)
      values($1,$2,$3,$4,$4,'plan',$5,1,5000,now()+interval '1 day')`, [planContract, lifecycle.p, plan, manager, json({estimate: {seconds: 60, tokens: 1000}})]);
    await q(`update project_organization_nodes set decision_needed=false where id=$1`, [manager]);
    assert.equal(await value(`select public.mission_claim_refused($1,'Worker model unavailable')`, [plan]), true);
    assert.equal((await events(lifecycle.p, 'assignment_returned_to_manager')).length, 0, 'a refusal for another reason stays with the claim');
    assert.equal(await value(`select public.mission_claim_refused($1,'SMART authority changed or expired')`, [plan]), true);
    assert.equal(await value(`select public.mission_claim_refused($1,'SMART authority changed or expired')`, [plan]), true);
    const returned = await events(lifecycle.p, 'assignment_returned_to_manager');
    assert.equal(returned.length, 1, 'once per assignment, reason and contract');
    assert.equal(returned[0].managerId, manager); assert.equal(returned[0].contractId, planContract); assert.equal(returned[0].paidInference, 0);
    assert.equal(await value(`select decision_needed from project_organization_nodes where id=$1`, [manager]), true);
    // Every authority refusal of the release's SMART admission returns it, each once.
    const authority = ['SMART authority changed or expired', 'SMART assignment capacity exhausted', 'SMART cumulative token authority exhausted',
      'Immediate manager SMART admission required before worker execution'];
    for (const reason of authority.slice(1)) {
      assert.equal(await value(`select public.mission_claim_refused($1,$2)`, [plan, reason]), true);
      assert.equal(await value(`select public.mission_claim_refused($1,$2)`, [plan, reason]), true);
    }
    assert.deepEqual((await events(lifecycle.p, 'assignment_returned_to_manager')).map(e => e.reason), authority);
    assert.deepEqual(await attention(refusedMission), [{manager_id: manager, assignment_id: plan, reason: 'returned_assignment'}]);
    // Returned work yet to run, as the claim takes it up: queued, or waiting externally between its steps.
    await q(`update mission_assignments set status='waiting_external' where id=$1`, [plan]);
    assert.deepEqual(await attention(refusedMission), [{manager_id: manager, assignment_id: plan, reason: 'returned_assignment'}], 'waiting externally');
    await q(`update mission_assignments set status='queued' where id=$1`, [plan]);
    await q(`update project_worker_contracts set contract=contract||'{"deadline":"later"}' where id=$1`, [planContract]);
    assert.deepEqual(await attention(refusedMission), [], 'a contract changed since the return is decided as it is now');
    await q(`update project_worker_contracts set contract=contract-'deadline' where id=$1`, [planContract]);
    assert.deepEqual(await attention(refusedMission), [{manager_id: manager, assignment_id: plan, reason: 'returned_assignment'}]);
    await mission(lifecycle.p, 'management', 'running', null, "now()+interval '1 day'", {organizationNodeId: manager});
    assert.deepEqual(await attention(refusedMission), [], 'the manager\'s next session takes it up');

    // A management session that changed nothing is not repeated for the same state, and does not reset the failure bound.
    const state = () => value(`select public.project_org_management_state($1,$2)`, [final.p, assessment]);
    const s1 = await state();
    assert.equal(await state(), s1);
    const unchanged = await mission(final.p, 'management', 'completed', null, "now()+interval '1 day'",
      {organizationNodeId: director, previousMissionId: assessment, unchanged: true, stateAfter: s1, completedAt: new Date().toISOString()});
    const braked = () => value(`select public.project_org_management_braked($1,$2,$3)`, [final.p, director, assessment]);
    assert.equal(await braked(), true);
    assert.equal(await value(`select public.project_org_management_braked($1,$2,$3)`, [final.p, director, id()]), false, 'only about the same lifecycle mission');
    assert.equal(await value(`select public.project_management_failures_since($1,$2)::text`, [final.p, director]), '-infinity', 'an unchanged session counts toward the bound');
    // Any owner action since the session, or the recovery interval of the named stop, allows one more session.
    for (const [event, data] of [['standing_project_retry', {kind: 'management_unchanged'}], ...['resume', 'note', 'context', 'amend', 'answer', 'approve'].map(e => [e, {}])]) {
      await q(`insert into project_events(project_id,event,data,created_at) values($1,$2,$3,clock_timestamp()+interval '1 second')`, [final.p, event, json(data)]);
      assert.equal(await braked(), false, event + ' after the session allows one more session');
      await q(`delete from project_events where project_id=$1 and event=$2`, [final.p, event]);
      assert.equal(await braked(), true);
    }
    // Every record a management command writes is part of the state, whole.
    await q(`insert into project_organization_plans(node_id,purpose) values($1,'Deliver the board')`, [director]);
    const s2 = await state();
    assert.notEqual(s2, s1, 'a plan');
    await q(`update project_organization_plans set updated_at=updated_at+interval '1 minute' where node_id=$1`, [director]);
    assert.equal(await state(), s2, 'a plan restated without change');
    await q(`update project_organization_plans set purpose='Deliver the board and reset' where node_id=$1`, [director]);
    assert.notEqual(await state(), s2, 'a revised plan');
    const s3 = await state();
    await q(`insert into project_organization_dependencies values($1,$2,$3)`, [final.p, director, director]);
    assert.notEqual(await state(), s3, 'a dependency');
    const s4 = await state();
    await q(`update project_organization_nodes set decision_needed=not decision_needed where id=$1`, [director]);
    assert.equal(await state(), s4, 'a decision flag is per-session bookkeeping');
    await q(`update project_organization_nodes set tools=array['manage'] where id=$1`, [director]);
    assert.notEqual(await state(), s4, 'any other node field');
    await q(`update agent_missions set project_evidence=project_evidence||jsonb_build_object('stateAfter',$2::text) where id=$1`, [unchanged, await state()]);
    assert.equal(await braked(), true);
    await q(`update agent_missions set detail='A worker result arrived' where id=$1`, [assessment]);
    assert.equal(await braked(), false, 'a change resumes at once');
    await q(`update agent_missions set project_evidence=project_evidence||'{"unchanged":false}' where id=$1`, [unchanged]);
    assert.notEqual(await value(`select public.project_management_failures_since($1,$2)::text`, [final.p, director]), '-infinity', 'a session that changed something resets the bound');

    // A completed session is unchanged only when its committed batch was nothing but ready and the state is the one it began with.
    for (const [commands, expected] of [[[{action: 'ready'}], true], [[{action: 'plan', purpose: 'Deliver the board and reset'}], false], [[], false],
      [[{action: 'ready'}, {action: 'resolve'}], false]]) {
      const session = await mission(final.p, 'management', 'completed', null, "now()+interval '1 day'",
        {organizationNodeId: director, previousMissionId: assessment, stateBefore: await state()});
      const sessionJob = await job(session, 'plan', 'completed');
      await q(`select public.project_org_management_session_completed($1,$2::jsonb)`, [sessionJob, json(commands)]);
      const recorded = await value(`select project_evidence from agent_missions where id=$1`, [session]);
      assert.equal(recorded.unchanged, expected, json(commands));
      assert.equal(recorded.readyOnly, expected, json(commands));
      assert.equal(recorded.stateAfter, await state());
    }
    const changedSession = await mission(final.p, 'management', 'completed', null, "now()+interval '1 day'",
      {organizationNodeId: director, previousMissionId: assessment, stateBefore: s1});
    await q(`select public.project_org_management_session_completed($1,'[{"action":"ready"}]'::jsonb)`, [await job(changedSession, 'plan', 'completed')]);
    assert.equal((await value(`select project_evidence from agent_missions where id=$1`, [changedSession])).unchanged, false, 'ready after a change of state');
    assert.equal((await events(final.p, 'management_session_completed')).length, 5);

    // The named stops of this release are recognised by their recorded detail.
    for (const [detail, kind] of [
      ['Project management made no change to the assessment work; the next decision waits for a change or the recovery interval.', 'management_unchanged'],
      ['Final package repair unavailable within its bounded authority: the package attempt limit is reached. Saved work, findings and usage records are retained.', 'repair_unavailable'],
      ['The same acceptance failure remains after targeted repair. No identical repair was started; saved work, findings and usage records are retained.', 'repair_identical_findings'],
      ['The research worker failed before its result could be verified: Provider request timed out', 'lifecycle_job_failed'],
      ['Final verified task binding is missing; completion and repair wait until the verified binding is restored.', 'final_binding_missing'],
      ['Worker window unavailable within its bounded authority: the review assignment needs 900 seconds and the deadlines of its reporting line and of the project leave 299. No management session was started; saved work and usage records are retained.', 'window_unavailable'],
      ['Worker window unavailable within its bounded authority. No management inference was purchased.', null],
      ['The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.', null],
      ['Approved project mission limit reached', null],
    ]) assert.equal(await value(`select public.project_org_named_stop_kind($1)`, [detail]), kind, detail);
    assert.equal(await value(`select public.project_org_lifecycle_mission($1)`, [final.p]), assessment);
    // A management or organization session stands for the lifecycle mission it decides about.
    const deciding = await mission(final.p, 'management', 'running', null, "now()+interval '1 day'", {organizationNodeId: director, previousMissionId: assessment});
    await q(`update work_projects set active_mission_id=$2 where id=$1`, [final.p, deciding]);
    assert.equal(await value(`select public.project_org_lifecycle_mission($1)`, [final.p]), assessment);
    await q(`update agent_missions set project_kind='organization_work' where id=$1`, [deciding]);
    assert.equal(await value(`select public.project_org_lifecycle_mission($1)`, [final.p]), assessment);
    await q(`update agent_missions set project_evidence='{"previousMissionId":"not a mission"}' where id=$1`, [deciding]);
    assert.equal(await value(`select public.project_org_lifecycle_mission($1)`, [final.p]), null);
    await q(`update work_projects set active_mission_id=$2 where id=$1`, [final.p, assessment]);
  } finally {
    if (other) await other.end().catch(() => {});
    if (client) await client.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
