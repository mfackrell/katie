import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// Whether the system may issue the plan's next run under the same owner decision is decided by
// developer_delivery_continuation_plan. This suite loads that function exactly as the migrations
// define it (the newest definition wins) into an isolated PostgreSQL with the few columns it reads,
// and pins the rule for a stop without progress: final for the release that produced it, continued
// only under another release and only while the plan has runs. Synthetic project, no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const source = name => readFileSync(new URL(name, migrationDir), 'utf8');
const definition = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) return null;
  const end = sql.indexOf('$function$;', start);
  assert.ok(end > start, `${name} is terminated`);
  return sql.slice(start, end + '$function$;'.length);
};
const newest = name => {
  const found = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort().map(file => definition(source(file), name)).filter(Boolean);
  assert.ok(found.length, `${name} is defined by a migration`);
  return found.at(-1);
};
const ids = {approval: '10000000-0000-4000-8000-000000000001', account: '10000000-0000-4000-8000-000000000002', task: '10000000-0000-4000-8000-000000000003',
  project: '10000000-0000-4000-8000-000000000004', grant: '10000000-0000-4000-8000-000000000005'};
const bound = 'a'.repeat(40), other = 'b'.repeat(40);

test('the rule is delivered by a re-runnable migration that grants nothing', () => {
  const name = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort().filter(file => definition(source(file), 'developer_delivery_continuation_plan')).at(-1);
  const sql = source(name);
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.match(sql, /revoke all on function public\.developer_delivery_continuation_plan\(uuid,text,jsonb\) from public,anon,authenticated;/);
  assert.doesNotMatch(sql, /^\s*grant\s/im, 'no privilege is granted');
  assert.doesNotMatch(sql, /^\s*(insert|update|delete|alter|drop|truncate)\b/im, 'the migration changes one function and no data');
});

test('a stop without progress continues only under another release and only while the plan has runs', {timeout: 120000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'delivery-continuation-pg-')), data = join(dir, 'data'), port = 55547;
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
    // Only the columns the function reads; the lineage is the stored authorization, as in production.
    await client.query(`
      create role anon; create role authenticated;
      create table benchmark_native_spending_approvals(id uuid primary key, task_id uuid, project_id uuid, account_id uuid, developer_authority jsonb,
        previous_developer_approval_id uuid, revoked_at timestamptz, deadline timestamptz, consumed_at timestamptz);
      create table benchmark_execution_grants(id uuid primary key, developer_approval_id uuid);
      create table benchmark_budget_accounts(id uuid primary key, frozen_at timestamptz);
      create table benchmark_budget_calls(account_id uuid, state text);
      create table agent_tasks(id uuid primary key, status text, external jsonb);
      create table work_projects(id uuid primary key, status text);
      create table project_events(project_id uuid, event text, data jsonb);
      create function public.developer_delivery_lineage(p_approval uuid) returns jsonb language sql stable as
        $$ select developer_authority->'deliveryAuthorization' from benchmark_native_spending_approvals where id=p_approval $$;`);
    await client.query(newest('developer_delivery_platform'));
    await client.query(newest('developer_delivery_continuation_plan'));
    const state = async ({stop, ordinal = 1, maxDispatches = 3, taskStatus = 'blocked'}) => {
      await client.query('truncate benchmark_native_spending_approvals, benchmark_execution_grants, benchmark_budget_accounts, benchmark_budget_calls, agent_tasks, work_projects, project_events');
      await client.query('insert into benchmark_budget_accounts values($1,null)', [ids.account]);
      await client.query('insert into work_projects values($1,$2)', [ids.project, 'running']);
      await client.query('insert into agent_tasks values($1,$2,$3)', [ids.task, taskStatus, JSON.stringify({receipt: {outcome: 'BLOCKED', run_id: 7001, ...stop}})]);
      await client.query(`insert into benchmark_native_spending_approvals values($1,$2,$3,$4,$5,null,null,now()+interval '1 day',now())`, [ids.approval, ids.task, ids.project, ids.account,
        JSON.stringify({releaseSha: bound, scopeHash: 'scope', deliveryAuthorization: {kind: 'delivery-authorization-v1', ordinal, sequence: ordinal, maxDispatches}})]);
      await client.query('insert into benchmark_execution_grants values($1,$2)', [ids.grant, ids.approval]);
    };
    const plan = async (release, checkpoint = null) => (await client.query('select public.developer_delivery_continuation_plan($1::uuid,$2,$3::jsonb) p',
      [ids.task, release, checkpoint ? JSON.stringify(checkpoint) : null])).rows[0].p;
    const stalled = {stop: 'no_progress', continuable: false};

    await state({stop: stalled});
    for (const release of [null, bound]) {
      const refused = await plan(release);
      assert.equal(refused.eligible, false); assert.equal(refused.reason, 'no_progress_on_release'); assert.equal(refused.ownerDecisionRequired, true); assert.equal(refused.stop, 'no_progress');
    }
    const continued = await plan(other);
    assert.equal(continued.eligible, true); assert.equal(continued.reason, 'no_progress'); assert.equal(continued.ownerDecisionRequired, false);
    assert.equal(continued.ordinal, 2); assert.equal(continued.previousOrdinal, 1); assert.equal(continued.maxDispatches, 3);
    // The typed spelling of the stop is read the same way.
    await state({stop: {stop: {kind: 'no_progress', continuable: false, phase: 'verification', detail: 'x'}}});
    assert.equal((await plan(other)).eligible, true);
    assert.equal((await plan(bound)).reason, 'no_progress_on_release');
    // The checkpoint must come from the run that stopped.
    const checkpoint = runId => ({taskId: ids.task, scopeHash: 'scope', checkpointSha: 'c'.repeat(40), runId, approvalId: ids.approval, grantId: ids.grant});
    assert.equal((await plan(other, checkpoint('7001'))).eligible, true);
    assert.equal((await plan(other, checkpoint('7002'))).reason, 'checkpoint_mismatch');

    // No run left in the plan: the owner decides, whatever the release.
    await state({stop: stalled, ordinal: 3});
    for (const release of [null, bound, other]) {
      const exhausted = await plan(release);
      assert.equal(exhausted.eligible, false); assert.equal(exhausted.reason, 'max_dispatches_reached'); assert.equal(exhausted.ownerDecisionRequired, true);
    }
    // Stops that end the authorization still do, under any release.
    for (const kind of ['plan_exhausted', 'scope_or_authority']) {
      await state({stop: {stop: kind, continuable: false}});
      for (const release of [null, bound, other]) {
        const terminal = await plan(release);
        assert.equal(terminal.eligible, false, kind); assert.equal(terminal.reason, 'stop_reason_terminal', kind); assert.equal(terminal.ownerDecisionRequired, true, kind);
      }
    }
    // Continuable stops are unchanged: they never depended on the release.
    for (const kind of ['run_time_exhausted', 'infrastructure']) {
      await state({stop: {stop: kind, continuable: true}});
      for (const release of [null, bound, other]) assert.equal((await plan(release)).eligible, true, kind);
      await state({stop: {stop: kind, continuable: false}});
      assert.equal((await plan(other)).reason, 'stop_reason_terminal', kind);
    }
    // A run still in flight is never continued.
    await state({stop: stalled, taskStatus: 'running'});
    assert.equal((await plan(other)).reason, 'run_in_flight');
  } finally {
    await client?.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
