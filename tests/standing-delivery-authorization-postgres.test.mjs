import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';

// The standing authorization and the platform maxima are delivered by one migration. This suite runs that
// migration, exactly as written, in an isolated PostgreSQL that holds the few objects it touches, with the
// owner decision function replaced by a recorder. It pins who may be decided for, that the decision is the
// ordinary one, that the record cannot be rewritten, and that the maxima no longer stop an ordinary project
// while every structural rule still holds. Synthetic owners and projects, no real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const migrationName = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort()
  .filter(file => readFileSync(new URL(file, migrationDir), 'utf8').includes('create table if not exists public.developer_standing_authorizations')).at(-1);
const sql = readFileSync(new URL(migrationName, migrationDir), 'utf8');
const owner = '20000000-0000-4000-8000-000000000001', stranger = '20000000-0000-4000-8000-000000000002';
const named = '20000000-0000-4000-8000-000000000011', earlier = '20000000-0000-4000-8000-000000000012', later = '20000000-0000-4000-8000-000000000013';
const task = '20000000-0000-4000-8000-000000000021', release = 'c'.repeat(40);
const proposal = n => String(n).repeat(64);

test('the migration grants the server nothing but reading, deciding and revoking', () => {
  assert.ok(migrationName, 'a migration creates the standing authorizations');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  const grants = [...sql.matchAll(/^\s*grant\s+([^;]+);/gim)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.deepEqual(grants.sort(), [
    'execute on function public.developer_standing_authorization(uuid,uuid) to service_role',
    'execute on function public.developer_standing_decide(uuid,text,text) to service_role',
    'execute on function public.developer_standing_revoke(uuid,uuid) to service_role',
    'select on table public.developer_standing_authorizations to service_role',
  ]);
  assert.doesNotMatch(sql, /grant[^;]*\b(insert|update|delete|all)\b[^;]*developer_standing_authorizations/i, 'the server cannot create or rewrite a standing authorization');
  assert.match(sql, /decided:=public\.benchmark_lifecycle_decide\(o\.owner_id,p_task,p_proposal,'approved',p_release\);/, 'the decision is the ordinary owner decision');
  assert.doesNotMatch(sql, /benchmark_lifecycle_decisions\s*\(/i, 'no decision row is written here');
  assert.doesNotMatch(sql, /^\s*(insert into|update)\s+public\.(benchmark_native_spending_approvals|benchmark_budget|benchmark_dollar|project_organization|project_work_packages|project_worker_contracts)/im,
    'no authority or ledger row is written here');
});

test('a standing authorization decides only for the projects it covers, through the ordinary decision', {timeout: 120000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'standing-authorization-pg-')), data = join(dir, 'data'), port = 55577;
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
    const refused = async (text, values, pattern) => { await assert.rejects(client.query(text, values), pattern); };
    // Only what the migration touches. The owner decision function is a recorder with the real signature and privileges.
    await client.query(`
      create role anon; create role authenticated; create role service_role;
      create table work_projects(id uuid primary key, created_at timestamptz not null default clock_timestamp(), token_allowance integer not null default 60000,
        budget_authorization_source text not null default 'estimated',
        constraint work_projects_token_allowance_check check (token_allowance >= 60000 and token_allowance <= 10000000 and (token_allowance <= 600000 or budget_authorization_source = 'user_approved')));
      create table benchmark_lifecycle_proposals(id text primary key, owner_id uuid not null, task_id uuid not null, project_id uuid not null, proposal jsonb not null);
      create table benchmark_lifecycle_decisions(proposal_id text primary key, owner_id uuid not null, decision text not null, developer_approval_id uuid);
      create table project_events(project_id uuid not null, event text not null, data jsonb not null);
      create table decide_calls(p_owner uuid, p_task uuid, p_proposal text, p_decision text, p_release text);
      create function public.benchmark_lifecycle_decide(p_owner uuid,p_task uuid,p_proposal text,p_decision text,p_release text)
       returns jsonb language plpgsql security definer set search_path=public as $$
      declare approval uuid:=gen_random_uuid();
      begin
       -- Like the real decision: one lock first, and a decision that exists is reported, never made twice.
       perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
       insert into decide_calls values(p_owner,p_task,p_proposal,p_decision,p_release);
       if p_proposal like '9%' then raise exception 'DELIVERY_PROPOSAL_STALE'; end if;
       if exists(select 1 from benchmark_lifecycle_decisions where proposal_id=p_proposal) then
        return (select jsonb_build_object('state',d.decision,'proposalId',d.proposal_id,'approvalId',d.developer_approval_id) from benchmark_lifecycle_decisions d where d.proposal_id=p_proposal);
       end if;
       insert into benchmark_lifecycle_decisions values(p_proposal,p_owner,p_decision,approval);
       return jsonb_build_object('state',p_decision,'proposalId',p_proposal,'approvalId',approval);
      end $$;
      revoke all on function public.benchmark_lifecycle_decide(uuid,uuid,text,text,text) from public,anon,authenticated,service_role;
      insert into work_projects(id,created_at) values('${named}',clock_timestamp()-interval '30 days'),('${earlier}',clock_timestamp()-interval '30 days');
    `);
    await client.query(sql);
    await client.query(sql); // re-runnable: the same records, the same functions
    const delivery = {authorization: 'delivery-authorization-v1', maximumAuthorizedExposureMicrousd: '142342520', expectedCostMicrousd: '3159930'};
    const offer = (id, project, who = owner, terms = delivery) => client.query('insert into benchmark_lifecycle_proposals values($1,$2,$3,$4,$5)', [id, who, task, project, terms]);
    const decide = id => one('select public.developer_standing_decide($1,$2,$3) r', [task, id, release]);
    const calls = async () => Number((await one('select count(*) n from decide_calls')).n);

    // The migration's own records are for the real owner; this owner has none yet.
    assert.equal(Number((await one('select count(*) n from developer_standing_authorizations')).n), 2, 'the directive is recorded once per scope, however often the migration runs');
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, named])).id, null);
    await offer(proposal(1), named);
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(1), release], /STANDING_AUTHORIZATION_REQUIRED/);
    assert.equal(await calls(), 0, 'without a standing authorization nothing is decided');

    // A record that names a project covers that project only.
    const namedGrant = (await one(`insert into developer_standing_authorizations(owner_id,project_id,directive,source) values($1,$2,'Do not wait for me.','test') returning id`, [owner, named])).id;
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, named])).id, namedGrant);
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, earlier])).id, null);
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [stranger, named])).id, null, 'another owner is never covered');
    assert.equal((await one('select public.developer_standing_authorization($1,null) id', [owner])).id, null);
    const decided = (await decide(proposal(1))).r;
    assert.equal(decided.state, 'approved'); assert.equal(decided.standing, true); assert.equal(decided.standingAuthorizationId, namedGrant);
    assert.deepEqual((await client.query('select * from decide_calls')).rows, [{p_owner: owner, p_task: task, p_proposal: proposal(1), p_decision: 'approved', p_release: release}],
      'the ordinary decision is called once, for the proposal owner, with the qualified release');
    const event = await one(`select data from project_events where event='lifecycle_standing_authorization_applied'`);
    assert.equal(event.data.standingAuthorizationId, namedGrant); assert.equal(event.data.proposalId, proposal(1)); assert.equal(event.data.taskId, task);
    assert.equal(event.data.approvalId, decided.approvalId); assert.equal(event.data.maximumAuthorizedExposureMicrousd, '142342520');

    // A decision that exists is reported as it stands and never repeated; an owner's refusal is final.
    const again = (await decide(proposal(1))).r;
    assert.equal(again.state, 'approved'); assert.equal(again.standing, false); assert.equal(await calls(), 1);
    await offer(proposal(2), named);
    await client.query(`insert into benchmark_lifecycle_decisions values($1,$2,'rejected',null)`, [proposal(2), owner]);
    assert.equal((await decide(proposal(2))).r.state, 'rejected'); assert.equal(await calls(), 1);
    assert.equal(Number((await one(`select count(*) n from project_events where event='lifecycle_standing_authorization_applied'`)).n), 1);

    // What the ordinary decision refuses stays refused, and leaves no trace of a standing decision.
    await offer(proposal(9), named);
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(9), release], /DELIVERY_PROPOSAL_STALE/);
    assert.equal(Number((await one(`select count(*) n from project_events where event='lifecycle_standing_authorization_applied'`)).n), 1);
    assert.equal(Number((await one('select count(*) n from benchmark_lifecycle_decisions where proposal_id=$1', [proposal(9)])).n), 0);

    // Two calls at once, or the owner's own approval in flight: one decision, recorded as standing only by the call that made it.
    const second = new pg.Client({host: '127.0.0.1', port, user: 'postgres', database: 'postgres'});
    await second.connect();
    try {
      const waitsForLock = async () => {
        for (let i = 0; i < 100; i++) {
          await client.query('select pg_stat_clear_snapshot()');
          if (Number((await one(`select count(*) n from pg_stat_activity where wait_event_type='Lock' and wait_event='advisory' and query like '%developer_standing_decide%'`)).n) === 1) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail('the second call never waited for the first');
      };
      const applied = async id => Number((await one(`select count(*) n from project_events where event='lifecycle_standing_authorization_applied' and data->>'proposalId'=$1`, [id])).n);
      await offer(proposal(6), named);
      await client.query('begin');
      const first = (await decide(proposal(6))).r;
      const overlapping = second.query('select public.developer_standing_decide($1,$2,$3) r', [task, proposal(6), release]);
      await waitsForLock();
      await client.query('commit');
      const late = (await overlapping).rows[0].r;
      assert.equal(first.standing, true); assert.equal(late.standing, false, 'the call that found the decision made did not make it');
      assert.equal(late.state, 'approved'); assert.equal(late.approvalId, first.approvalId);
      assert.equal(await applied(proposal(6)), 1, 'one decision, one record of it');
      assert.equal(Number((await one('select count(*) n from decide_calls where p_proposal=$1', [proposal(6)])).n), 1);
      await offer(proposal(7), named);
      await client.query('begin');
      await client.query(`select public.benchmark_lifecycle_decide($1,$2,$3,'approved',$4)`, [owner, task, proposal(7), release]); // the owner's own approval, not yet committed
      const behindOwner = second.query('select public.developer_standing_decide($1,$2,$3) r', [task, proposal(7), release]);
      await waitsForLock();
      await client.query('commit');
      assert.equal((await behindOwner).rows[0].r.standing, false);
      assert.equal(await applied(proposal(7)), 0, "the owner's own decision is never recorded as a standing one");
    } finally { await second.end().catch(() => {}); }

    // Only a delivery plan of this task; a project the record does not name is not covered.
    await offer(proposal(3), named, owner, {version: 'ordinary-native-authorization-v1'});
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(3), release], /STANDING_DELIVERY_PLAN_REQUIRED/);
    await refused('select public.developer_standing_decide($1,$2,$3)', ['20000000-0000-4000-8000-000000000099', proposal(1), release], /STANDING_PROPOSAL_UNKNOWN/);
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(8), release], /STANDING_PROPOSAL_UNKNOWN/);
    await offer(proposal(4), earlier);
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(4), release], /STANDING_AUTHORIZATION_REQUIRED/);

    // A record without a project covers what the owner starts afterwards, never a project that already existed.
    const general = (await one(`insert into developer_standing_authorizations(owner_id,project_id,directive,source) values($1,null,'Do not wait for me.','test') returning id`, [owner])).id;
    await client.query('insert into work_projects(id) values($1)', [later]);
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, later])).id, general);
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, earlier])).id, null, 'an existing project is not restarted by a general authorization');
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, named])).id, namedGrant, 'the record that names the project answers for it');
    await refused(`insert into developer_standing_authorizations(owner_id,project_id,directive,source) values($1,null,'again','test')`, [owner], /developer_standing_authorizations_one_active/);

    // The record is what the owner said: it cannot be rewritten or removed, only revoked once, by its owner.
    await refused(`update developer_standing_authorizations set directive='Spend more.' where id=$1`, [namedGrant], /immutable/);
    await refused(`update developer_standing_authorizations set project_id=$2 where id=$1`, [namedGrant, earlier], /immutable/);
    await refused('delete from developer_standing_authorizations where id=$1', [namedGrant], /immutable/);
    await refused('truncate developer_standing_authorizations', [], /immutable/);
    assert.equal((await one('select public.developer_standing_revoke($1,$2) r', [stranger, namedGrant])).r, false, 'only its owner revokes it');
    assert.equal((await one('select public.developer_standing_revoke($1,$2) r', [owner, namedGrant])).r, true);
    assert.equal((await one('select public.developer_standing_revoke($1,$2) r', [owner, namedGrant])).r, false);
    await refused(`update developer_standing_authorizations set revoked_at=null where id=$1`, [namedGrant], /immutable/);
    assert.equal((await one('select public.developer_standing_authorization($1,$2) id', [owner, named])).id, null, 'a revoked record covers nothing');
    await offer(proposal(5), named);
    await refused('select public.developer_standing_decide($1,$2,$3)', [task, proposal(5), release], /STANDING_AUTHORIZATION_REQUIRED/);
    assert.equal(Number((await one(`select count(*) n from decide_calls where p_proposal=$1`, [proposal(5)])).n), 0, 'a refusal before the decision asks for nothing');

    // A revoked record stays revoked: applying the migration again never restores what was ended.
    const seeded = (await client.query(`select id,owner_id from developer_standing_authorizations where source like 'Owner instruction%' order by id`)).rows;
    assert.equal(seeded.length, 2);
    for (const row of seeded) assert.equal((await one('select public.developer_standing_revoke($1,$2) r', [row.owner_id, row.id])).r, true);
    await client.query(sql);
    const after = (await client.query(`select id,revoked_at from developer_standing_authorizations where source like 'Owner instruction%' order by id`)).rows;
    assert.deepEqual(after.map(row => row.id), seeded.map(row => row.id), 'no new record');
    assert.ok(after.every(row => row.revoked_at !== null), 'and none restored');

    // The server role reads, decides and revokes; it cannot create a record, and nobody else can do anything.
    const may = async (role, privilege, object, kind) => (await one(kind === 'table' ? 'select has_table_privilege($1,$2,$3) ok' : 'select has_function_privilege($1,$2,$3) ok', [role, object, privilege])).ok;
    assert.equal(await may('service_role', 'select', 'developer_standing_authorizations', 'table'), true);
    for (const privilege of ['insert', 'update', 'delete', 'truncate']) assert.equal(await may('service_role', privilege, 'developer_standing_authorizations', 'table'), false, 'service_role may not ' + privilege);
    for (const role of ['anon', 'authenticated']) {
      assert.equal(await may(role, 'select', 'developer_standing_authorizations', 'table'), false);
      for (const fn of ['developer_standing_authorization(uuid,uuid)', 'developer_standing_decide(uuid,text,text)', 'developer_standing_revoke(uuid,uuid)'])
        assert.equal(await may(role, 'execute', fn, 'function'), false, role + ' may not call ' + fn);
    }
    assert.equal(await may('service_role', 'execute', 'developer_standing_decide(uuid,text,text)', 'function'), true);

    // Platform maxima: ordinary use no longer meets them; every structural rule still holds.
    const platform = (await one('select public.developer_delivery_platform() p')).p;
    assert.ok(platform.maxCumulativeTokens >= 1000000000 && platform.maxProjectTokens >= 1000000000 && platform.maxCalls >= 1000000);
    assert.ok(platform.maxProjectTokens <= 2147483647, 'the project allowance is a 32-bit column');
    assert.ok(BigInt(platform.organizationCeilingCapMicrousd) >= 100000000000n);
    assert.match(platform.organizationCeilingCapMicrousd, /^[0-9]{1,12}$/);
    assert.equal(platform.maxLedgerMicrousdPerMillion, '28000000', 'the price bound stays the one the ledger enforces at admission');
    assert.deepEqual([platform.minDurationSeconds, platform.maxDurationSeconds, platform.maxReservationTokens, platform.maxDispatches, platform.maxAuthorityChainLength, platform.managementMissionTokens],
      [60, 31536000, 120000, 50, 200, 60000], 'structural bounds are unchanged');
    assert.deepEqual(platform.proposalValiditySeconds, {min: 259200, max: 2592000});
    const limits = over => ({cumulativeTokens: 7738926, developmentTokens: 7258926, developmentCalls: 286, completionTokens: 480000, completionCalls: 12,
      assessmentTokens: 480000, assessmentCalls: 12, perCallMicrousd: 1680000, ceilingMicrousd: '91360816', durationSeconds: 175200, ...over});
    const valid = async over => (await one('select public.developer_validate_limits($1::jsonb) ok', [JSON.stringify(limits(over))])).ok;
    assert.equal(await valid({}), true);
    assert.equal(await valid({cumulativeTokens: 250000000, developmentTokens: 249000000}), true, 'a large project is no longer refused at ten million tokens');
    assert.equal(await valid({developmentCalls: 250000, assessmentCalls: 20000}), true);
    assert.equal(await valid({cumulativeTokens: platform.maxCumulativeTokens + 1, developmentTokens: 5}), false);
    assert.equal(await valid({developmentCalls: platform.maxCalls + 1}), false);
    assert.equal(await valid({cumulativeTokens: 0}), false);
    assert.equal(await valid({developmentTokens: 7738927}), false, 'development never exceeds the cumulative limit');
    assert.equal(await valid({completionTokens: 7258927}), false);
    assert.equal(await valid({completionCalls: 287}), false);
    assert.equal(await valid({perCallMicrousd: 0}), false);
    assert.equal(await valid({ceilingMicrousd: '1'}), false, 'the ceiling is never below one call');
    assert.equal(await valid({durationSeconds: 59}), false); assert.equal(await valid({durationSeconds: 31536001}), false);
    assert.equal(await valid({cumulativeTokens: '7738926x'}), false); assert.equal(await valid({extra: 1}), false);
    assert.equal((await one(`select public.developer_validate_limits('[]'::jsonb) ok`)).ok, false);

    // The project allowance follows the same maximum; its other two rules stay.
    const allowance = (value, source) => client.query('update work_projects set token_allowance=$2, budget_authorization_source=$3 where id=$1', [named, value, source]);
    await allowance(250000000, 'user_approved');
    await allowance(platform.maxProjectTokens, 'user_approved');
    await assert.rejects(allowance(platform.maxProjectTokens + 1, 'user_approved'), /work_projects_token_allowance_check/);
    await assert.rejects(allowance(700000, 'estimated'), /work_projects_token_allowance_check/);
    await assert.rejects(allowance(59999, 'user_approved'), /work_projects_token_allowance_check/);
    await allowance(600000, 'estimated');

    // A maximum that cannot be read validates nothing: the answer is false, never null (callers treat null as valid).
    await client.query(`create or replace function public.developer_delivery_platform() returns jsonb language sql immutable as
      $$ select '{"maxCumulativeTokens":2000000000,"minDurationSeconds":60,"maxDurationSeconds":31536000}'::jsonb $$`);
    assert.equal(await valid({}), false);
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
