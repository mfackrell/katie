import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import pg from 'pg';
import {deliveryPlan} from '../scripts/benchmark/delivery-plan.mjs';

// The database validates every server plan itself (developer_delivery_plan_check)
// before it derives any ledger from it. This suite loads the pure validation
// functions exactly as the delivery migrations define them into an isolated
// PostgreSQL and checks that a plan built by the JS estimator for a synthetic
// project is accepted, and that tampered plans are refused.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const policy = JSON.parse(read('../config/delivery-policy.json'));
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const deliveryMigrations = readdirSync(migrationDir).filter(name => /^20261218\d{6}_delivery_.*\.sql$/.test(name)).sort();
const source = name => readFileSync(new URL(name, migrationDir), 'utf8');
const functionDefinition = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.ok(start >= 0, `${name} is defined`);
  const end = sql.indexOf('$function$;', start);
  assert.ok(end > start, `${name} is terminated`);
  return sql.slice(start, end + '$function$;'.length);
};

const price = (model, input, output, maximum = null) => ({
  expected: {provider: 'acme', model, inputMicrousdPerMillion: String(input), outputMicrousdPerMillion: String(output), ledgerMicrousdPerMillion: String(Math.max(input, output))},
  maximum: maximum ?? {provider: 'acme', model, ledgerMicrousdPerMillion: String(Math.max(input, output))},
});
const prices = {
  native: price('coder-x', 1000000, 8000000), completion: price('coder-x', 1000000, 8000000),
  management: price('planner-s', 2000000, 10000000, {provider: 'other', model: 'planner-l', ledgerMicrousdPerMillion: '40000000'}),
  assessment: price('coder-x', 1000000, 8000000),
};
// A synthetic service project (not a game) that already ran once and stopped in repair.
const checkpoint = {
  runId: '700000000001', checkpointSha: 'a'.repeat(40), completedCheckpointSha: 'b'.repeat(40), phase: 'repair',
  lastCompleted: {phase: 'review', verification: {version: 1, kind: 'project-verification', passed: false, stages: [
    {id: 'typecheck', status: 'passed', failures: []}, {id: 'gate', status: 'failed', failures: [{scenario: 'one'}, {scenario: 'two'}]},
  ]}, adaptiveRepair: {version: 2, iteration: 1, nextAction: 'repair'}},
};
const plan = deliveryPlan({
  checkpoint, snapshot: {model: 'coder-x'},
  history: {native: {calls: 14, reservedTokens: 210000, actualTokens: 150000, peakReservedTokens: 18000, inputTokens: 140000, outputTokens: 10000,
    runs: [{executionEpoch: 1, calls: 14, reservedTokens: 210000, actualTokens: 150000, peakReservedTokens: 18000}]},
  phases: [{stage: 'implementation', calls: 12, inputTokens: 120000, outputTokens: 9000, seconds: 600, completed: true}],
  management: {missions: 6, calls: 12, reservedTokens: 200000, actualTokens: 120000, peakMissionTokens: 38000}},
  scope: {allowedPaths: 9, changedFiles: 11, changedLines: 640, contract: {scenarios: 6, steps: 48, modelScenarios: 0, profiles: 2, requirements: 14}},
  prices,
  organization: {authority: {ceilingMicrousd: '250000000', perCallMicrousd: '30000000', heldExposureMicrousd: '10000000'},
    project: {tokenAllowance: 2000000, usedTokens: 500000, maxMissions: 50, missions: 20, maxCycles: 4, cycles: 1},
    nodes: [], package: null, contracts: [{role: 'development', estimateSeconds: 7200}],
    exceptions: {unresolved: 3, requiringManagement: 1}, smartEstimateFloorSeconds: 7200},
  policy,
});

test('delivery migrations are re-runnable: guarded tables, indexes and triggers', () => {
  assert.equal(deliveryMigrations.length, 6);
  for (const name of deliveryMigrations) {
    const sql = source(name);
    assert.match(sql, /^begin;/m, name);
    assert.match(sql, /^commit;\s*$/m, name);
    assert.doesNotMatch(sql, /^\s*create\s+(unique\s+)?(table|index)\s+(?!if not exists)/im, `${name}: create table/index without if not exists`);
    for (const match of sql.matchAll(/^\s*create\s+trigger\s+(\w+)\s[\s\S]*?\son\s+([\w.]+)/gim)) {
      assert.ok(sql.includes(`drop trigger if exists ${match[1]} on ${match[2]};`), `${name}: trigger ${match[1]} is dropped before it is created`);
    }
    assert.doesNotMatch(sql, /already amended'; END IF;/, `${name}: a patch block refuses a second application`);
  }
});

test('the database accepts the estimator plan and refuses tampered plans', {timeout: 120000}, async () => {
  const bin = process.env.KATIE_TEST_PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/tmp/katie-pg-bin'].find(p => existsSync(join(p, 'initdb')));
  assert.ok(bin, 'isolated native PostgreSQL is required (KATIE_TEST_PG_BIN)');
  const dir = mkdtempSync(join(tmpdir(), 'delivery-plan-pg-')), data = join(dir, 'data'), port = 55531;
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
    const state = source(deliveryMigrations[0]), terms = source(deliveryMigrations[1]);
    // The platform maxima are the newest definition any migration gives them.
    const platformSource = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort().map(source)
      .filter(sql => sql.includes('create or replace function public.developer_delivery_platform(')).at(-1);
    await client.query(functionDefinition(platformSource, 'developer_delivery_platform'));
    for (const name of ['developer_delivery_integer', 'developer_delivery_money', 'developer_delivery_absent', 'developer_delivery_stage',
      'developer_delivery_plan_check', 'developer_delivery_covers']) await client.query(functionDefinition(terms, name));
    const platform = (await client.query('select public.developer_delivery_platform() p')).rows[0].p;
    // Named platform bounds, and the policy's fallback copies agree with the database.
    assert.ok(Number.isSafeInteger(platform.maxAuthorityChainLength) && platform.maxAuthorityChainLength >= platform.maxDispatches);
    for (const key of Object.keys(policy.platform)) assert.deepEqual(policy.platform[key], platform[key], `platform.${key}`);
    const context = {platform, prices, account: {model: 'coder-x'}, organization: {smartEstimateFloorSeconds: 7200}};
    const check = candidate => client.query('select public.developer_delivery_plan_check($1::jsonb,$2::jsonb,$3::jsonb,$4)',
      [JSON.stringify(candidate), JSON.stringify(context), JSON.stringify(checkpoint), checkpoint.checkpointSha]);
    await check(plan);
    const tampered = {
      totalsTokens: p => { p.totals.maxTokens -= 1; },
      totalsExposure: p => { p.totals.maxExposureMicrousd = String(BigInt(p.totals.maxExposureMicrousd) - 1n); },
      nativeCalls: p => { p.native.maxCalls += 1; },
      price: p => { p.basis.prices.native.maximum.ledgerMicrousdPerMillion = '1'; },
      extraKey: p => { p.bonus = 1; },
      otherRun: p => { p.basis.checkpoint.runId = '1'; },
      dispatches: p => { p.native.maxDispatches = platform.maxDispatches + 1; },
    };
    for (const [name, change] of Object.entries(tampered)) {
      const candidate = structuredClone(plan); change(candidate);
      await assert.rejects(check(candidate), /DELIVERY_PLAN_INVALID/, name);
    }
    const covers = (await client.query('select public.developer_delivery_covers($1::jsonb) c', [JSON.stringify(plan)])).rows[0].c;
    assert.ok(covers.some(item => /^Release to \w+, followed by live verification/.test(item)), covers.join(' | '));
  } finally {
    await client?.end().catch(() => {});
    if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {encoding: 'utf8', timeout: 30000});
    rmSync(dir, {recursive: true, force: true});
  }
});
