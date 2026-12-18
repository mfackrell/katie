// The guarded store of incremental deployed acceptance on a real PostgreSQL.
// The exact migration file is loaded twice (it must be re-runnable); only the
// pre-existing table it references is a minimal fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';

const MIGRATION = readFileSync('supabase/migrations/20261218210000_deployed_acceptance_units.sql', 'utf8');
const FIXTURES = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create table work_projects(id uuid primary key);
`;

async function cluster() {
  const bin = process.env.KATIE_TEST_PG_BIN || '/usr/lib/postgresql/16/bin';
  assert.ok(existsSync(join(bin, 'initdb')), 'Actual PostgreSQL required');
  const root = mkdtempSync(join(tmpdir(), 'katie-deployed-acceptance-')), data = join(root, 'data'), log = join(root, 'postgres.log');
  const port = await new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(e => e ? fail(e) : ok(p)); }); });
  const run = (name, args) => { const r = spawnSync(join(bin, name), args, {encoding: 'utf8', timeout: 30000}); assert.equal(r.status, 0, r.stderr + (existsSync(log) ? readFileSync(log, 'utf8') : '')); };
  run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  run('pg_ctl', ['-D', data, '-l', log, '-o', "-h '' -k " + root + ' -p ' + port, '-w', 'start']);
  const db = new pg.Client({host: root, port, user: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000});
  await db.connect();
  return {db, stop: async () => { await db.end().catch(() => {}); run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']); rmSync(root, {recursive: true, force: true}); }};
}

test('deployed acceptance store: binding, idempotent completion, attempt counting, discard and privileges', {timeout: 120_000}, async () => {
  const {db, stop} = await cluster();
  try {
    await db.query(FIXTURES);
    await db.query(MIGRATION);
    await db.query(MIGRATION);
    const project = randomUUID();
    await db.query('insert into work_projects values ($1)', [project]);
    const binding = (over = {}) => ({projectId: project, purpose: 'browser_check', headSha: 'a'.repeat(40), deploymentId: 3, statusId: 4,
      contractHash: 'e'.repeat(64), engineVersion: 'acceptance-units-1', ...over});
    await db.query('set role service_role');
    const store = async (b, unit, status, result, reason = null, detail = null) =>
      (await db.query('select deployed_acceptance_store($1, $2, $3, $4, $5, $6) as r', [b, unit, status, result, reason, detail])).rows[0].r;
    const read = async b => (await db.query('select deployed_acceptance_read($1) as r', [b])).rows[0].r;
    const fails = async (promise, code) => { await assert.rejects(promise, error => error.message.includes(code)); await db.query('select 1'); };

    // Inconclusive attempts are counted; a complete result is final.
    assert.equal((await store(binding(), 'control:mobile-390-light', 'inconclusive', null, 'network', 'net::ERR_FAILED')).attempts, 1);
    assert.equal((await store(binding(), 'control:mobile-390-light', 'inconclusive', null, 'deadline')).attempts, 2);
    const done = await store(binding(), 'control:mobile-390-light', 'complete', {available: true, issues: []});
    assert.equal(done.status, 'complete');
    const again = await store(binding(), 'control:mobile-390-light', 'inconclusive', null, 'network');
    assert.deepEqual([again.status, again.result], ['complete', {available: true, issues: []}], 'a later write never replaces a complete unit');
    await store(binding(), 'visual:mobile-390-light', 'complete', {passed: true});
    assert.deepEqual((await read(binding())).map(r => [r.unit, r.status]), [['control:mobile-390-light', 'complete'], ['visual:mobile-390-light', 'complete']]);
    assert.deepEqual(await read(binding({statusId: 5})), [], 'another binding reads nothing');

    // Any change of the binding discards the progress of (project, purpose); other purposes are untouched.
    await store(binding({purpose: 'assessment_visual'}), 'visual:desktop-light', 'complete', {passed: true});
    await store(binding({deploymentId: 9}), 'control:desktop-light', 'inconclusive', null, 'server-error');
    assert.deepEqual(await read(binding()), []);
    assert.equal((await read(binding({deploymentId: 9}))).length, 1);
    assert.equal((await read(binding({purpose: 'assessment_visual'}))).length, 1);
    await store(binding({deploymentId: 9, engineVersion: 'acceptance-units-2'}), 'control:desktop-light', 'complete', {available: false, issues: []});
    assert.deepEqual((await read(binding({deploymentId: 9}))), [], 'an engine version change discards as well');

    // Guards.
    await fails(store({...binding(), extra: 1}, 'control:x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_BINDING_INVALID');
    await fails(store(binding({headSha: 'A'.repeat(40)}), 'control:x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_BINDING_INVALID');
    await fails(store(binding({deploymentId: '3'}), 'control:x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_BINDING_INVALID');
    await fails(store(binding({purpose: 'Browser'}), 'control:x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_BINDING_INVALID');
    await fails(store(binding({projectId: randomUUID()}), 'control:x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_PROJECT_UNKNOWN');
    await fails(store(binding(), 'control:x', 'complete', null), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'complete', {}, 'network'), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'inconclusive', null, null), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'inconclusive', {}, 'network'), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'Control x', 'complete', {}), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'passed', {}), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'inconclusive', null, 'network', 'x'.repeat(601)), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    await fails(store(binding(), 'control:x', 'complete', {big: 'x'.repeat(1100000)}), 'DEPLOYED_ACCEPTANCE_UNIT_INVALID');
    const discarded = (await db.query('select deployed_acceptance_discard($1) as n', [binding({deploymentId: 9})])).rows[0].n;
    assert.equal(discarded, 1, 'discard removes the progress of (project, purpose) under any binding');
    assert.equal((await db.query('select deployed_acceptance_discard($1) as n', [binding({purpose: 'assessment_visual'})])).rows[0].n, 1);

    // Only the service role: no table or function access for client roles; RLS on.
    await db.query('reset role');
    for (const role of ['anon', 'authenticated']) {
      await db.query('set role ' + role);
      await fails(db.query('select deployed_acceptance_read($1)', [binding()]), 'permission denied');
      await fails(db.query('select deployed_acceptance_store($1, $2, $3, $4, null, null)', [binding(), 'control:x', 'complete', {}]), 'permission denied');
      await fails(db.query('select * from deployed_acceptance_units'), 'permission denied');
      await db.query('reset role');
    }
    assert.equal((await db.query("select relrowsecurity from pg_class where relname = 'deployed_acceptance_units'")).rows[0].relrowsecurity, true);
  } finally { await stop(); }
});
