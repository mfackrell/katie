// The SQL guards of the general project release phase on a real PostgreSQL,
// and the release phase itself (lib/projects/release.ts) against them. The
// exact migration file is loaded (twice: it must be re-runnable); only the
// pre-existing tables and functions it reads are minimal fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import pg from 'pg';
import {modules} from './helpers/load-project-modules.mjs';

const MIGRATION = readFileSync('supabase/migrations/20261218200000_project_release_phase.sql', 'utf8');
// The release requests the production build of the default-branch head (a later migration patching project_release_record).
const PRODUCTION_REQUEST = readFileSync('supabase/migrations/20261220080000_release_requests_production_build.sql', 'utf8');
// The way back of a failed release, and stand-ins for what it asks of the projects: which one is covered, what holds one.
const WAY_BACK = readFileSync('supabase/migrations/20261222120100_release_way_back.sql', 'utf8');
const COVERED = `
create table covered(project_id uuid primary key); create table held(project_id uuid primary key, reason text);
create function project_usage_metered(p_project uuid) returns boolean language sql stable as 'select exists (select 1 from covered where project_id = p_project)';
create function project_held(p_project uuid) returns text language sql stable as 'select reason from held where project_id = p_project';
create table deployed_acceptance_units(project_id uuid, purpose text, status text);
`;
const sha = c => c.repeat(40);
const VERIFIED = sha('a'), BASE = sha('b'), INTEGRATION = sha('c'), LATER = sha('d');
const SCOPE = 'f'.repeat(64), CONTRACT = 'e'.repeat(64);

const FIXTURES = `
create extension if not exists pgcrypto;
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create table work_projects(id uuid primary key, status text, verified_sha text, approved_hash text, approval_hash text, completion_contract jsonb,
  preview jsonb, repository_id uuid, actor_id uuid, chat_id uuid, detail text, result text, updated_at timestamptz default now());
create table project_events(id bigserial primary key, project_id uuid, event text, data jsonb, created_at timestamptz default now());
create table benchmark_native_spending_approvals(id uuid primary key, project_id uuid, owner_id uuid, actor_id uuid, chat_id uuid, task_id uuid,
  trial_id uuid, developer_authority jsonb, developer_proposal_id text, revoked_at timestamptz, created_at timestamptz default now());
create table benchmark_lifecycle_proposals(id text primary key, owner_id uuid, project_id uuid, task_id uuid, proposal jsonb);
create table benchmark_lifecycle_decisions(proposal_id text, owner_id uuid, decision text, developer_approval_id uuid, created_at timestamptz default now());
create table project_scope_ratification_approvals(project_id uuid, scope_hash text, approved_at timestamptz);
create table project_runs(id uuid primary key default gen_random_uuid(), project_id uuid, kind text, ordinal integer, outcome jsonb);
create table agent_tasks(id uuid primary key, status text, external jsonb, repository_full_name text);
create table repo_sync_runs(id uuid primary key, repository_full_name text);
create function standalone_verify_scope(uuid, uuid, uuid) returns boolean language sql as 'select true';
create table published(project_id uuid, text text);
create function project_publish(p uuid, t text) returns void language sql as 'insert into published values (p, t)';
grant insert, select on project_events to service_role; grant usage on sequence project_events_id_seq to service_role;
`;

async function cluster() {
  const bin = process.env.KATIE_TEST_PG_BIN || '/usr/lib/postgresql/16/bin';
  assert.ok(existsSync(join(bin, 'initdb')), 'Actual PostgreSQL required');
  const root = mkdtempSync(join(tmpdir(), 'katie-project-release-')), data = join(root, 'data'), log = join(root, 'postgres.log');
  const port = await new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(e => e ? fail(e) : ok(p)); }); });
  const run = (name, args) => { const r = spawnSync(join(bin, name), args, {encoding: 'utf8', timeout: 30000}); assert.equal(r.status, 0, r.stderr + (existsSync(log) ? readFileSync(log, 'utf8') : '')); };
  run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  run('pg_ctl', ['-D', data, '-l', log, '-o', "-h '' -k " + root + ' -p ' + port, '-w', 'start']);
  const db = new pg.Client({host: root, port, user: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000});
  await db.connect();
  const connect = async database => { const client = new pg.Client({host: root, port, user: 'postgres', database, connectionTimeoutMillis: 5000}); await client.connect(); return client; };
  return {db, connect, stop: async () => { await db.end().catch(() => {}); run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']); rmSync(root, {recursive: true, force: true}); }};
}

const plan = release => ({kind: 'delivery-plan-v1', stages: [{id: 'completion'}, ...(release ? [{id: 'release', target: 'production'}] : [])]});

async function seed(db, {release = true} = {}) {
  const project = randomUUID(), owner = randomUUID(), actor = randomUUID(), chat = randomUUID(), task = randomUUID(), repo = randomUUID(), approval = randomUUID();
  const proposal = randomUUID().replaceAll('-', '');
  await db.query(`insert into repo_sync_runs values ($1, 'acme/widgets')`, [repo]);
  await db.query(`insert into work_projects(id, status, verified_sha, approved_hash, approval_hash, completion_contract, preview, repository_id, actor_id, chat_id)
    values ($1, 'completed', $2, $3, $3, $4, $5, $6, $7, $8)`, [project, VERIFIED, SCOPE, {scopeHash: SCOPE, allowedPaths: ['app/feature/', 'lib/feature.ts']},
    {headSha: VERIFIED, browserAcceptance: {passed: true, headSha: VERIFIED, contractHash: CONTRACT}}, repo, actor, chat]);
  await db.query(`insert into agent_tasks values ($1, 'ready', $2, 'acme/widgets')`, [task, {issueNumber: '41',
    receipt: {issue_number: '41', run_id: '9001', repository: 'acme/widgets', outcome: 'READY', tested_head_sha: VERIFIED, reviewed_head_sha: VERIFIED}}]);
  await db.query(`insert into project_runs(project_id, kind, ordinal, outcome) values ($1, 'development', 1, $2)`, [project, {head: VERIFIED, taskId: task}]);
  await db.query(`insert into benchmark_lifecycle_proposals values ($1, $2, $3, $4, $5)`, [proposal, owner, project, task,
    {version: 'lifecycle-owner-proposal-v1', proposed: {delivery: plan(release)}}]);
  await db.query(`insert into benchmark_native_spending_approvals(id, project_id, owner_id, actor_id, chat_id, task_id, developer_authority, developer_proposal_id)
    values ($1, $2, $3, $4, $5, $6, $7, $8)`, [approval, project, owner, actor, chat, task,
    {scopeHash: SCOPE, delivery: {kind: 'delivery-authorization-v1', proposalId: proposal, rootApprovalId: approval, plan: plan(release)}}, proposal]);
  await db.query(`insert into benchmark_lifecycle_decisions(proposal_id, owner_id, decision, developer_approval_id) values ($1, $2, 'approved', $3)`, [proposal, owner, approval]);
  return project;
}

const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0];
const rejects = (db, sql, args, pattern) => assert.rejects(db.query(sql, args), pattern);
const asService = async (db, sql, args) => {
  await db.query('begin'); await db.query('set local role service_role');
  try { return await db.query(sql, args); } finally { await db.query('rollback'); }
};

test('project release SQL: re-runnable, owner-consent gated, monotonic, evidence-bound and append-only', {timeout: 120000}, async () => {
  const {db, connect, stop} = await cluster();
  try {
    await db.query(FIXTURES);
    await db.query(MIGRATION);
    await db.query(MIGRATION);
    await db.query(PRODUCTION_REQUEST);
    await db.query(PRODUCTION_REQUEST);

    // Existing inserts of ordinary events by the deployed server are unaffected; release events are reserved.
    const other = randomUUID();
    assert.equal((await asService(db, `insert into project_events(project_id, event, data) values ($1, 'resume', '{}') returning event`, [other])).rows[0].event, 'resume');
    await assert.rejects(asService(db, `insert into project_events(project_id, event, data) values ($1, 'project_release_released', '{}')`, [other]), /PROJECT_RELEASE_EVENT_DENIED/);
    await assert.rejects(asService(db, `update project_releases set state = 'released'`, []), /permission denied/);

    // A delegation without the release stage authorizes nothing.
    const plain = await seed(db, {release: false});
    assert.equal((await one(db, 'select project_release_authorized($1) as ok', [plain])).ok, false);
    assert.equal((await one(db, 'select project_release_request($1) as r', [plain])).r.reason, 'release_not_authorized');

    const project = await seed(db);
    assert.equal((await one(db, 'select project_release_authorized($1) as ok', [project])).ok, true);
    const claimed = (await one(db, 'select project_release_claim(120) as c')).c;
    assert.equal(claimed.project_id, project);
    assert.equal(claimed.state, 'requested');
    assert.deepEqual(claimed.scope_prefixes, ['app/feature/', 'lib/feature.ts']);
    const id = claimed.id, lease = claimed.lease;
    const step = (to, evidence) => db.query('select project_release_transition($1, $2, $3, $4, null) as r', [id, lease, to, evidence]);
    const record = (kind, evidence) => db.query('select project_release_record($1, $2, $3, $4, null) as r', [id, lease, kind, evidence]);

    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, randomUUID(), 'integrating', {nonce: '0'.repeat(32)}], /LEASE_LOST/);
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'qualifying', {}], /NOT_MONOTONIC/);
    await step('integrating', {nonce: '1'.repeat(32)});
    await step('integrating', {nonce: '1'.repeat(32)});
    const branch = 'release/' + project.replaceAll('-', '').slice(0, 8) + '-' + VERIFIED.slice(0, 12);
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'qualifying',
      {baseSha: BASE, integrationSha: INTEGRATION, integrationBranch: 'release/other', prNumber: 5, defaultBranch: 'main'}], /EVIDENCE_INVALID/);
    await step('qualifying', {baseSha: BASE, integrationSha: INTEGRATION, integrationBranch: branch, prNumber: 5, defaultBranch: 'main'});
    const acceptance = {passed: true, headSha: INTEGRATION, projectId: project, contractHash: CONTRACT, deploymentId: 7, statusId: 8, url: 'https://x-abcdefghi-t.vercel.app/feature'};
    // No Preview acceptance (and so no merge) before the exact commit is qualified.
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'preview_verified',
      {deploymentId: 7, statusId: 8, url: acceptance.url, acceptance}], /EVIDENCE_MISSING: qualification/);
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'qualification', {runId: 3, conclusion: 'failure', headSha: INTEGRATION}], /EVIDENCE_INVALID/);
    await record('qualification', {runId: 3, conclusion: 'success', headSha: INTEGRATION});
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'preview_verified',
      {deploymentId: 7, statusId: 8, url: acceptance.url, acceptance: {...acceptance, headSha: VERIFIED}}], /EVIDENCE_INVALID/);
    await step('preview_verified', {deploymentId: 7, statusId: 8, url: acceptance.url, acceptance});
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'merging',
      {nonce: '2'.repeat(32), expectedHead: VERIFIED, expectedBase: BASE}], /EVIDENCE_INVALID/);
    await step('merging', {nonce: '2'.repeat(32), expectedHead: INTEGRATION, expectedBase: BASE});
    await record('merge', {mergeSha: INTEGRATION});
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'merged',
      {mergeSha: INTEGRATION, migrationRunId: 4, migrationConclusion: 'failure'}], /EVIDENCE_INVALID/);
    await step('merged', {mergeSha: INTEGRATION, migrationRunId: 4, migrationConclusion: 'success'});
    // A production head or build is recorded only while the release waits for production.
    for (const [kind, evidence] of [['production_head', {head: INTEGRATION}], ['production_requested', {head: INTEGRATION, outcome: 'requesting'}]])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, kind, evidence], /EVIDENCE_INVALID/);
    await step('awaiting_production', {});
    const request = await one(db, `select data from project_events where project_id = $1 and event = 'project_release_awaiting_production'`, [project]);
    assert.equal(request.data.commitSha, INTEGRATION);
    assert.match(request.data.window, /approvals and native dispatch pause/);
    const events = async name => (await db.query(`select data from project_events where project_id = $1 and event = $2 order by id`, [project, name])).rows.map(r => r.data);

    // The default-branch head the release sees: lease-fenced, typed, recorded with when it was first seen; the same head changes nothing.
    const seen = async () => one(db, 'select production_head h, production_head_seen_at at from project_releases where id = $1', [id]);
    assert.deepEqual(await seen(), {h: null, at: null});
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, randomUUID(), 'production_head', {head: INTEGRATION}], /LEASE_LOST/);
    for (const bad of [{head: 'main'}, {}, {head: 'C'.repeat(40)}, {head: INTEGRATION + 'c'}])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_head', bad], /EVIDENCE_INVALID/);
    await record('production_head', {head: INTEGRATION});
    const first = await seen();
    assert.equal(first.h, INTEGRATION);
    assert.ok(first.at);
    await db.query('select pg_sleep(0.02)');
    await record('production_head', {head: INTEGRATION});
    assert.deepEqual(await seen(), first, 'the same head keeps the time it was first seen');
    await record('production_head', {head: LATER});
    const second = await seen();
    assert.equal(second.h, LATER);
    assert.ok(second.at > first.at, 'a new head is seen from now');
    const heads = await events('project_release_production_head');
    assert.deepEqual(heads.map(d => [d.head, d.mergeSha, d.releaseId, d.state]), [[INTEGRATION, INTEGRATION, id, 'awaiting_production'], [LATER, INTEGRATION, id, 'awaiting_production']],
      'one event per new head, none for the same head');
    // Both are set or neither, and the head is a full commit id, also for a privileged session.
    for (const bad of [`production_head = 'main'`, 'production_head_seen_at = null', 'production_head = null'])
      await rejects(db, `update project_releases set ${bad} where id = $1`, [id], /project_releases_production_head_check/);

    // Production build requests: 'requesting' is recorded before the hook is called and counts the request (per head and per
    // release); 'requested' or 'failed' records the hook's answer to that request, changes no counter and is kept as the
    // last answer: requested, or the class of the refusal ('gone': the provider refused the hook itself; 'down': no answer,
    // a timeout, 408, 429 or 5xx), with since when no request was accepted.
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, randomUUID(), 'production_requested', {head: INTEGRATION, outcome: 'requesting'}], /LEASE_LOST/);
    for (const bad of [{head: 'main', outcome: 'requesting'}, {head: INTEGRATION, outcome: 'deployed'}, {outcome: 'requesting'}, {head: INTEGRATION}])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', bad], /EVIDENCE_INVALID/);
    const counted = async () => one(db, 'select production_request_head h, production_requests n, production_head_requests k, production_requested_at at from project_releases where id = $1', [id]);
    const answered = async () => one(db, 'select production_request_outcome o, production_unanswered_since s from project_releases where id = $1', [id]);
    assert.deepEqual(await counted(), {h: null, n: 0, k: 0, at: null});
    assert.deepEqual(await answered(), {o: null, s: null});
    for (const answer of [{outcome: 'requested'}, {outcome: 'failed', refusal: 'down'}, {outcome: 'failed', refusal: 'gone'}])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: INTEGRATION, ...answer}], /EVIDENCE_INVALID/);
    await record('production_requested', {head: INTEGRATION, outcome: 'requesting'});
    let c = await counted();
    assert.deepEqual([c.h, c.n, c.k, Boolean(c.at)], [INTEGRATION, 1, 1, true]);
    assert.deepEqual(await answered(), {o: null, s: null}, 'a request is no answer');
    // A refusal carries its class, an accepted request none.
    for (const bad of [{head: INTEGRATION, outcome: 'deployed'}, {head: INTEGRATION}, {head: INTEGRATION, outcome: 'failed'},
      {head: INTEGRATION, outcome: 'failed', refusal: 'refused'}, {head: INTEGRATION, outcome: 'failed', refusal: null},
      {head: INTEGRATION, outcome: 'requested', refusal: 'down'}, {head: INTEGRATION, outcome: 'requested', refusal: null}])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', bad], /EVIDENCE_INVALID/);
    await record('production_requested', {head: INTEGRATION, outcome: 'requested', job: 'j'.repeat(100), jobState: 'S'.repeat(50), detail: null});
    assert.deepEqual(await counted(), c, 'an answer changes no counter');
    assert.deepEqual(await answered(), {o: 'requested', s: null});
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: LATER, outcome: 'requested'}], /EVIDENCE_INVALID/);
    await record('production_requested', {head: INTEGRATION, outcome: 'requesting'});
    assert.deepEqual(await answered(), {o: 'requested', s: null}, 'a request keeps the last answer');
    await record('production_requested', {head: INTEGRATION, outcome: 'failed', refusal: 'down', job: null, jobState: null, detail: 'x'.repeat(500)});
    c = await counted();
    assert.deepEqual([c.h, c.n, c.k], [INTEGRATION, 2, 2]);
    const outage = await answered();
    assert.equal(outage.o, 'down');
    assert.ok(outage.s, 'the first request not accepted sets since when');
    await db.query('select pg_sleep(0.02)');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook could not be reached (TimeoutError)'});
    assert.deepEqual(await answered(), outage, 'a further request not accepted, also of another head, keeps since when');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'gone', detail: 'The deploy hook answered HTTP 404'});
    assert.deepEqual(await answered(), {o: 'gone', s: null}, 'a refused hook is an answer');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook answered HTTP 503'});
    const again = await answered();
    assert.equal(again.o, 'down');
    assert.ok(again.s > outage.s, 'an outage after an answer starts anew');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'requested', job: 'job-3', jobState: 'PENDING', detail: `The default branch moved to ${INTEGRATION}.`});
    assert.deepEqual(await answered(), {o: 'requested', s: null}, 'an accepted request ends the outage');
    c = await counted();
    assert.deepEqual([c.h, c.n, c.k], [LATER, 6, 4]);
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: INTEGRATION, outcome: 'failed', refusal: 'down'}], /EVIDENCE_INVALID/);
    const requests = await events('project_release_production_requested');
    assert.deepEqual(requests.map(d => [d.head, d.outcome, d.requests, d.headRequests, d.mergeSha]),
      [[INTEGRATION, 'requesting', 1, 1, INTEGRATION], [INTEGRATION, 'requesting', 2, 2, INTEGRATION], [LATER, 'requesting', 3, 1, INTEGRATION],
        [LATER, 'requesting', 4, 2, INTEGRATION], [LATER, 'requesting', 5, 3, INTEGRATION], [LATER, 'requesting', 6, 4, INTEGRATION]]);
    const answers = await events('project_release_production_request_result');
    assert.deepEqual(answers.map(d => [d.head, d.outcome, d.refusal, d.job, d.jobState, d.requests, d.headRequests, d.mergeSha]),
      [[INTEGRATION, 'requested', null, 'j'.repeat(64), 'S'.repeat(32), 1, 1, INTEGRATION], [INTEGRATION, 'failed', 'down', null, null, 2, 2, INTEGRATION],
        [LATER, 'failed', 'down', null, null, 3, 1, INTEGRATION], [LATER, 'failed', 'gone', null, null, 4, 2, INTEGRATION],
        [LATER, 'failed', 'down', null, null, 5, 3, INTEGRATION], [LATER, 'requested', null, 'job-3', 'PENDING', 6, 4, INTEGRATION]]);
    const since = answers.map(d => d.unansweredSince);
    assert.deepEqual(since.map(s => s === null), [true, false, false, true, false, true], 'each answer carries since when no request was accepted');
    assert.equal(since[2], since[1], 'one outage, one start');
    assert.notEqual(since[4], since[1]);
    assert.equal(answers[1].detail.length, 300, 'a refusal detail is bounded');
    assert.equal(answers[5].detail, `The default branch moved to ${INTEGRATION}.`);
    assert.equal([...requests, ...answers].every(d => d.releaseId === id && d.state === 'awaiting_production'), true);
    // The deployed server cannot write the counters or the last answer directly, and a request is no proof: the state is unchanged.
    for (const write of ['production_requests = 0', `production_request_outcome = 'requested'`, 'production_unanswered_since = null'])
      await assert.rejects(asService(db, `update project_releases set ${write} where id = $1`, [id]), /permission denied/);
    await assert.rejects(asService(db, `update project_releases set production_head = $2 where id = $1`, [id, INTEGRATION]), /permission denied/);
    assert.equal((await one(db, 'select state from project_releases where id = $1', [id])).state, 'awaiting_production');
    // The deployed server (service_role) records heads, requests and answers through the function; the bound is enforced by the database.
    assert.equal((await asService(db, "select project_release_record($1, $2, $3, $4, null)->>'production_head' as h", [id, lease, 'production_head',
      {head: INTEGRATION}])).rows[0].h, INTEGRATION);
    assert.equal((await asService(db, "select (project_release_record($1, $2, $3, $4, null)->>'production_requests')::int as n", [id, lease, 'production_requested',
      {head: LATER, outcome: 'requesting'}])).rows[0].n, 7);
    assert.deepEqual((await asService(db, "select (r->>'production_requests')::int as n, r->>'production_request_outcome' as o, r->>'production_unanswered_since' is not null as s from (select project_release_record($1, $2, $3, $4, null) as r) x",
      [id, lease, 'production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook answered HTTP 503'}])).rows[0], {n: 6, o: 'down', s: true});
    await db.query('update project_releases set production_requests = 999 where id = $1', [id]);
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    assert.equal((await counted()).n, 1000, 'the thousandth request is counted');
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: LATER, outcome: 'requesting'}], /EVIDENCE_INVALID/);
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'gone', detail: 'answered at the bound'});
    assert.equal((await counted()).n, 1000, 'the answer to the last request is still recorded');
    assert.deepEqual(await answered(), {o: 'gone', s: null});
    // Also for a privileged session: the counters stay bounded, a request is counted with its head and its time, and
    // without a request there is neither.
    for (const bad of ['production_requests = 1001, production_head_requests = 1', 'production_head_requests = production_requests + 1',
      'production_requests = -1, production_request_outcome = null', 'production_request_head = null', 'production_requested_at = null',
      'production_requests = 0, production_head_requests = 0, production_request_outcome = null',
      'production_requests = 0, production_head_requests = 0, production_request_outcome = null, production_requested_at = null',
      'production_requests = 0, production_head_requests = 0, production_request_outcome = null, production_request_head = null'])
      await rejects(db, `update project_releases set ${bad} where id = $1`, [id], /project_releases_production_request_check/);
    // The last answer is one of three and follows a request; since when no request was accepted is set exactly while the
    // last answer is 'down'.
    for (const bad of [`production_request_outcome = 'deployed'`, `production_request_outcome = 'failed'`,
      'production_requests = 0, production_head_requests = 0, production_request_head = null, production_requested_at = null',
      'production_unanswered_since = now()', `production_request_outcome = 'requested', production_unanswered_since = now()`,
      'production_request_outcome = null, production_unanswered_since = now()', `production_request_outcome = 'down'`])
      await rejects(db, `update project_releases set ${bad} where id = $1`, [id], /project_releases_production_outcome_check/);
    await db.query(`update project_releases set production_request_outcome = 'down', production_unanswered_since = now() where id = $1`, [id]);
    await db.query('update project_releases set production_request_outcome = null, production_unanswered_since = null where id = $1', [id]);
    await db.query('update project_releases set production_requests = 3, production_head_requests = 1 where id = $1', [id]);
    // A down answer that the release marks as the start of a new outage (restart: the previous request was longer ago than
    // its policy allows within one) starts it now; without restart it continues the outage. Restart is true only, and
    // only with a down answer.
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook answered HTTP 503'});
    const begun = await answered();
    assert.equal(begun.o, 'down');
    await db.query('select pg_sleep(0.02)');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook answered HTTP 503'});
    assert.deepEqual(await answered(), begun, 'without restart the outage continues');
    await db.query('select pg_sleep(0.02)');
    await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: LATER, outcome: 'requesting', restart: true}],
      /EVIDENCE_INVALID/);
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    for (const bad of [{outcome: 'failed', refusal: 'down', restart: false}, {outcome: 'failed', refusal: 'down', restart: 'true'},
      {outcome: 'failed', refusal: 'down', restart: null}, {outcome: 'failed', refusal: 'down', restart: 1}, {outcome: 'failed', refusal: 'gone', restart: true},
      {outcome: 'requested', restart: true}, {outcome: 'failed', restart: true}])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'production_requested', {head: LATER, ...bad}], /EVIDENCE_INVALID/);
    assert.deepEqual(await answered(), begun, 'a refused record changes nothing');
    await db.query('select pg_sleep(0.02)');
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', restart: true, detail: 'The deploy hook answered HTTP 502'});
    const restarted = await answered();
    assert.equal(restarted.o, 'down');
    assert.ok(restarted.s > begun.s, 'a new outage starts now');
    // Now: when the answer is recorded, as for the first down answer, not when its request was.
    const {production_requested_at: requestedAt} = await one(db, 'select production_requested_at from project_releases where id = $1', [id]);
    assert.ok(restarted.s > requestedAt, 'the new outage starts when its first answer is recorded');
    const result = (await events('project_release_production_request_result')).at(-1);
    assert.deepEqual([result.outcome, result.refusal, new Date(result.unansweredSince).getTime()], ['failed', 'down', restarted.s.getTime()]);
    await db.query('select pg_sleep(0.02)');
    await record('production_requested', {head: LATER, outcome: 'requesting'});
    await record('production_requested', {head: LATER, outcome: 'failed', refusal: 'down', detail: 'The deploy hook answered HTTP 503'});
    assert.deepEqual(await answered(), restarted, 'and continues from then');
    await db.query('update project_releases set production_request_outcome = null, production_unanswered_since = null where id = $1', [id]);
    await db.query('update project_releases set production_requests = 3, production_head_requests = 1 where id = $1', [id]);
    // Neither kind publishes a text.
    const published = async () => Number((await one(db, 'select count(*) as n from published where project_id = $1', [project])).n);
    const texts = await published();
    await db.query('select project_release_record($1, $2, $3, $4, $5)', [id, lease, 'production_head', {head: INTEGRATION}, 'not published']);
    await db.query('select project_release_record($1, $2, $3, $4, $5)', [id, lease, 'production_requested', {head: LATER, outcome: 'requesting'}, 'not published']);
    await db.query('select project_release_record($1, $2, $3, $4, $5)', [id, lease, 'production_requested', {head: LATER, outcome: 'requested'}, 'not published']);
    assert.equal(await published(), texts);
    await db.query('update project_releases set production_requests = 3, production_head_requests = 1 where id = $1', [id]);

    // An impediment is stated once per kind and state; one with a key (what it concerns) is stated again when the key changes.
    const impediment = async () => (await one(db, 'select impediment from project_releases where id = $1', [id])).impediment;
    const statements = async () => Number((await one(db, `select count(*) as n from project_events where project_id = $1 and event = 'project_release_impediment'`, [project])).n);
    const stated = await statements(), causes = LATER + '0123456789abcdef';
    await record('impediment', {kind: 'production_head_unverified', detail: 'checks of d', minimumAction: 'correct', key: causes});
    assert.deepEqual([(await impediment()).kind, (await impediment()).key, (await impediment()).state], ['production_head_unverified', causes, 'awaiting_production']);
    await record('impediment', {kind: 'production_head_unverified', detail: 'checks of d again', minimumAction: 'correct', key: causes});
    assert.equal(await statements(), stated + 1, 'the same kind, state and key is stated once');
    await record('impediment', {kind: 'production_head_unverified', detail: 'checks of c', minimumAction: 'correct', key: INTEGRATION + 'fedcba9876543210'});
    assert.equal(await statements(), stated + 2, 'a changed key is stated again');
    assert.equal((await impediment()).detail, 'checks of c');
    await record('impediment', {kind: 'production_pending', detail: 'pending', minimumAction: 'none'});
    assert.equal('key' in await impediment(), false, 'an impediment without a key keeps its earlier shape');
    await record('impediment', {kind: 'production_pending', detail: 'pending again', minimumAction: 'none'});
    assert.equal(await statements(), stated + 3);
    assert.equal(((await asService(db, "select project_release_record($1, $2, $3, $4, null)->'impediment' as i", [id, lease, 'impediment',
      {kind: 'production_request_failed', detail: 'x', minimumAction: 'y', key: LATER + 'gone'}])).rows[0].i).key, LATER + 'gone');
    for (const key of ['', 'UPPER', 'x'.repeat(65), 'a b', null, 7])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, 'impediment', {kind: 'production_head_unverified', key}], /EVIDENCE_INVALID/);
    // The project note holds the longest action the release states whole: for the longest repository name (39 + 1 + 100
    // characters), every required action of a head (as tests/project-release-state.test.mjs pins it, at most 600
    // characters); the note keeps 600.
    const note = async () => (await one(db, 'select detail from work_projects where id = $1', [project])).detail;
    const longest = `All of these are required: (1) Run the qualification workflow (ci.yml) for exactly ${LATER} (a push run on the default branch or a `
      + 'dispatched run on any branch); (2) Run the production migration workflow (migrate.yml) on the default branch at exactly that commit; (3) '
      + `Approve, cancel or rerun what holds the website review run https://github.com/${'o'.repeat(39)}/${'r'.repeat(100)}/actions/runs/12345678901; the `
      + 'release continues once all of them succeeded.';
    assert.equal(longest.length, 594);
    for (const [action, kept] of [[longest, longest], ['a'.repeat(600), 'a'.repeat(600)], ['b'.repeat(601), 'b'.repeat(600)]]) {
      await record('impediment', {kind: 'production_head_unverified', detail: 'checks of d', minimumAction: action, key: LATER + action.length.toString(16).padStart(16, '0')});
      assert.equal(await note(), 'Release waiting (production_head_unverified): ' + kept, String(action.length));
      assert.equal((await impediment()).minimumAction, action, 'the record keeps the action whole');
    }

    // Production proof: the runtime commit must be the default-branch head and be (or contain) the merge.
    const live = {environment: 'production', url: 'https://widgets.example.com/', commitSha: INTEGRATION};
    for (const bad of [{...live, runtimeCommit: LATER, defaultHead: LATER}, {...live, runtimeCommit: INTEGRATION, defaultHead: LATER},
      {...live, runtimeCommit: INTEGRATION, defaultHead: INTEGRATION, environment: 'preview'}, {...live, runtimeCommit: INTEGRATION, defaultHead: INTEGRATION, url: 'https://widgets.example.com/x'}])
      await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'live_verifying', bad], /EVIDENCE_INVALID/);
    await step('live_verifying', {...live, runtimeCommit: LATER, defaultHead: LATER, containsMerge: true});
    const liveAcceptance = {passed: true, headSha: LATER, projectId: project, contractHash: CONTRACT, url: 'https://widgets.example.com/feature'};
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'released', {acceptance: {...liveAcceptance, headSha: INTEGRATION}}], /EVIDENCE_INVALID/);
    await rejects(db, 'select project_release_transition($1, $2, $3, $4, null)', [id, lease, 'released', {acceptance: {...liveAcceptance, url: 'https://elsewhere.example.com/feature'}}], /EVIDENCE_INVALID/);
    await step('released', {acceptance: liveAcceptance});
    for (const [kind, evidence] of [['production_head', {head: INTEGRATION}], ['production_requested', {head: LATER, outcome: 'requesting'}],
      ['production_requested', {head: LATER, outcome: 'requested'}]])
      await rejects(db, 'select project_release_record($1, $2, $3, $4, null)', [id, lease, kind, evidence], /EVIDENCE_INVALID/);
    await record('issue_commented', {commentId: 99});
    await record('issue_closed', {});
    await db.query('select project_release_record($1, $2, $3, $4, $5)', [id, lease, 'published', {}, 'Released to production.']);
    const final = await one(db, 'select * from project_releases where id = $1', [id]);
    assert.equal(final.state, 'released');
    assert.ok(final.closed_at);
    assert.equal((await one(db, 'select status, verified_sha from work_projects where id = $1', [project])).status, 'completed');

    // The row and its trail are immutable, also for a privileged session.
    await rejects(db, `update project_releases set merge_sha = $2 where id = $1`, [id, LATER], /EVIDENCE_IMMUTABLE|TERMINAL/);
    await rejects(db, `delete from project_releases where id = $1`, [id], /HISTORY_IMMUTABLE/);
    await rejects(db, `update project_events set data = '{}' where project_id = $1 and event = 'project_release_released'`, [project], /HISTORY_IMMUTABLE/);
    assert.equal((await one(db, 'select project_release_claim(120) as c')).c, null, 'a closed release is never claimed again');

    // A live definition that changed (the anchor of the patch is gone) is refused, never patched blindly.
    await db.query('create database drift');
    const drift = await connect('drift');
    try {
      await drift.query(FIXTURES.replace(/create role [^;]+;\s*/g, ''));
      await drift.query(MIGRATION);
      await drift.query(`do $d$ begin execute replace(pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure),
        'A stuck step is stated once per kind, visibly, instead of looping silently.', 'A stuck step is stated.'); end $d$`);
      await assert.rejects(drift.query(PRODUCTION_REQUEST), /Live definition changed: project_release_record impediment branch is not present exactly once/);
      await drift.query('rollback');
      const definition = (await drift.query(`select pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure) as d`)).rows[0].d;
      assert.equal(definition.includes('production_head'), false, 'nothing was patched');
    } finally { await drift.end(); }

    // A database that holds an earlier, unreleased version of this patch (its result event without the last answer) is
    // refused, never patched twice or skipped as if it were this version.
    await db.query('create database earlier');
    const earlier = await connect('earlier');
    try {
      await earlier.query(FIXTURES.replace(/create role [^;]+;\s*/g, ''));
      await earlier.query(MIGRATION);
      await earlier.query(PRODUCTION_REQUEST);
      await earlier.query(`do $d$ begin execute replace(pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure),
        'production_unanswered_since', 'production_answered_at'); end $d$`);
      const definition = async () => (await earlier.query(`select pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure) as d`)).rows[0].d;
      const before = await definition();
      assert.equal(before.includes('project_release_production_request_result'), true);
      await assert.rejects(earlier.query(PRODUCTION_REQUEST), /Live definition changed: project_release_record holds an earlier unreleased version of this patch/);
      await earlier.query('rollback');
      assert.equal(await definition(), before, 'nothing was patched');
    } finally { await earlier.end(); }

    // So is the previous version, which keeps the last answer and production_unanswered_since but handles no restart (a
    // down answer always continues the outage): this version's patch with its restart handling taken out, as it was.
    await db.query('create database previous');
    const previous = await connect('previous');
    try {
      await previous.query(FIXTURES.replace(/create role [^;]+;\s*/g, ''));
      await previous.query(MIGRATION);
      await previous.query(PRODUCTION_REQUEST);
      const definition = async () => (await previous.query(`select pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure) as d`)).rows[0].d;
      let shape = await definition();
      for (const [now, then] of [
        [` keeps it as the last answer. A 'down' answer continues the current\n    -- outage, or starts a new one with restart (true only): the release decides that from the time of the previous\n    -- request, which 'requesting' has replaced by now.\n`,
          ' keeps it as the last answer.\n'],
        [`if r.production_requests >= 1000 or e ? 'restart' then`, 'if r.production_requests >= 1000 then'],
        [`or (e->>'outcome' = 'requested' and e ? 'refusal')\n        or (e ? 'restart' and (e->'restart' is distinct from 'true'::jsonb or e->>'refusal' is distinct from 'down')) then`,
          `or (e->>'outcome' = 'requested' and e ? 'refusal') then`],
        [`then case when e ? 'restart' then now() else coalesce(production_unanswered_since, now()) end end`, 'then coalesce(production_unanswered_since, now()) end'],
      ]) {
        assert.equal(shape.split(now).length, 2, now);
        shape = shape.replace(now, then);
      }
      await previous.query(shape);
      const before = await definition();
      assert.deepEqual(['production_requested', 'project_release_production_request_result', 'production_unanswered_since', 'restart'].map(name => before.includes(name)),
        [true, true, true, false]);
      await assert.rejects(previous.query(PRODUCTION_REQUEST), /Live definition changed: project_release_record holds an earlier unreleased version of this patch/);
      await previous.query('rollback');
      assert.equal(await definition(), before, 'nothing was patched');
    } finally { await previous.end(); }

    // So is the first such version, which records production_requested but has neither the result event nor the last
    // answer: a branch of that kind inserted before the impediment branch, as it was.
    await db.query('create database original');
    const original = await connect('original');
    try {
      await original.query(FIXTURES.replace(/create role [^;]+;\s*/g, ''));
      await original.query(MIGRATION);
      await original.query(`do $d$ begin execute replace(pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure),
        $b$  elsif p_kind = 'impediment' then$b$, $b$  elsif p_kind = 'production_requested' then
    if r.state <> 'awaiting_production' or coalesce(e->>'head', '') !~ '^[a-f0-9]{40}$' then
      raise exception 'PROJECT_RELEASE_EVIDENCE_INVALID';
    end if;
    perform project_release_event(r, 'project_release_production_requested', jsonb_build_object('head', e->>'head', 'mergeSha', r.merge_sha));
    p_text := null;
  elsif p_kind = 'impediment' then$b$); end $d$`);
      const definition = async () => (await original.query(`select pg_get_functiondef('public.project_release_record(uuid,uuid,text,jsonb,text)'::regprocedure) as d`)).rows[0].d;
      const before = await definition();
      assert.deepEqual(['production_requested', 'project_release_production_request_result', 'production_unanswered_since'].map(name => before.includes(name)),
        [true, false, false]);
      await assert.rejects(original.query(PRODUCTION_REQUEST), /Live definition changed: project_release_record holds an earlier unreleased version of this patch/);
      await original.query('rollback');
      assert.equal(await definition(), before, 'nothing was patched');
      assert.equal((await original.query(`select count(*)::int as n from information_schema.columns where table_name = 'project_releases'
        and column_name in ('production_requests', 'production_request_outcome', 'production_unanswered_since')`)).rows[0].n, 0, 'nor any column added');
    } finally { await original.end(); }
  } finally { await stop(); }
});

// The server modules around the release phase, none of which these tests call, and the steps of a release up to its merge.
const releasePhase = (digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')) => modules({
  '@/lib/data/supabase/admin': {getSupabaseAdminClient() { throw Error('no Supabase client in this test'); }},
  '@/lib/agents/development': {completionJson() { throw Error('unused'); }, immutablePreviewUrl: raw => raw},
  '@/lib/projects/preview': {verifyDeployedPreview() { throw Error('unused'); }, advanceDeployedPreview() { throw Error('unused'); },
    advanceDeployedProduction() { throw Error('unused'); }, PreviewAccessUnavailable: class extends Error {}},
  '@/lib/projects/contract': {digest},
  '@octokit/rest': {Octokit: class {}},
});
const untilMerged = async (db, project, id, lease) => {
  const step = (to, evidence) => db.query('select project_release_transition($1, $2, $3, $4, null)', [id, lease, to, evidence]);
  const record = (kind, evidence) => db.query('select project_release_record($1, $2, $3, $4, null)', [id, lease, kind, evidence]);
  await step('integrating', {nonce: '1'.repeat(32)});
  await step('qualifying', {baseSha: BASE, integrationSha: INTEGRATION, integrationBranch: 'release/' + project.replaceAll('-', '').slice(0, 8) + '-' + VERIFIED.slice(0, 12),
    prNumber: 5, defaultBranch: 'main'});
  await record('qualification', {runId: 3, conclusion: 'success', headSha: INTEGRATION});
  const acceptance = {passed: true, headSha: INTEGRATION, projectId: project, contractHash: CONTRACT, deploymentId: 7, statusId: 8, url: 'https://x-abcdefghi-t.vercel.app/feature'};
  await step('preview_verified', {deploymentId: 7, statusId: 8, url: acceptance.url, acceptance});
  await step('merging', {nonce: '2'.repeat(32), expectedHead: INTEGRATION, expectedBase: BASE});
  await record('merge', {mergeSha: INTEGRATION});
  await step('merged', {mergeSha: INTEGRATION, migrationRunId: 4, migrationConclusion: 'success'});
};

// The release phase itself, transpiled as it is with its policy, against the same SQL: every record, statement and
// transition it makes while it requests the production build must be one this database accepts, so no shape of its
// evidence rests on a fake store alone. Only GitHub, the deploy hook and the clock are scripted; time passes by moving
// the release's own times back, which the database does not fence.
test('project release phase on PostgreSQL: the database accepts what the release records while it requests the production build', {timeout: 120000}, async () => {
  const load = releasePhase();
  const {advanceProjectRelease} = load('@/lib/projects/release'), {RELEASE_POLICY: policy} = load('@/lib/projects/release-policy');
  const NEWER = sha('f'), HOOK = 'https://deploy-hook.example.com/hook', ORIGIN = 'https://widgets.example.com';
  // The longest time between two requests of one outage of the hook (the longest retry interval and the slowest poll).
  const gap = policy.production.requestRetryMaxSeconds + Math.max(policy.pollSeconds.production, policy.pollSeconds.productionSlow);
  const {db, connect, stop} = await cluster();
  let service = null;
  try {
    await db.query(FIXTURES);
    await db.query(MIGRATION);
    await db.query(PRODUCTION_REQUEST);
    // Every pass first asks for failed releases to try again; here is none.
    await db.query(`create function project_release_way_back(p_first integer, p_most integer) returns jsonb language sql as $f$ select '{"tried": [], "failed": []}'::jsonb $f$`);
    const project = await seed(db);
    // The steps up to the merge, as the first test takes them; the release takes it from there.
    const {id, lease} = (await one(db, 'select project_release_claim(120) as c')).c;
    await untilMerged(db, project, id, lease);
    await db.query('select project_release_yield($1, $2, 0)', [id, lease]);

    // The deployed server's view: the service role (which, as on Supabase, is not subject to row level security) calls
    // the functions by name, as the database client does.
    await db.query('alter role service_role bypassrls');
    service = await connect('postgres');
    await service.query('set role service_role');
    const refused = [];
    const rpc = async (name, args) => {
      const names = Object.keys(args);
      try {
        return (await service.query(`select public.${name}(${names.map((key, i) => `${key} => $${i + 1}`).join(', ')}) as r`, names.map(key => args[key]))).rows[0].r;
      } catch (error) {
        refused.push(`${name} ${args.p_kind ?? args.p_to ?? ''}: ${error.message}`);
        throw error;
      }
    };
    let head = INTEGRATION, answer = {ok: false, status: 503, reason: 'The deploy hook answered HTTP 503'}, calls = 0;
    const runs = new Map();
    const run = (runId, workflow, commit, conclusion) => ({id: runId, status: 'completed', conclusion, event: 'push', path: '.github/workflows/' + workflow,
      head_sha: commit, head_branch: 'main', created_at: new Date().toISOString(), repository: {full_name: 'acme/widgets'}, head_repository: {full_name: 'acme/widgets'}});
    const github = {
      repos: {
        async get() { return {data: {default_branch: 'main'}}; },
        async compareCommitsWithBasehead({basehead}) {
          assert.equal(basehead.split('...')[0], INTEGRATION);
          return {data: {status: 'ahead', behind_by: 0}};
        },
      },
      git: {async getRef({ref}) { assert.equal(ref, 'heads/main'); return {data: {object: {sha: head}}}; }},
      actions: {
        async listWorkflowRuns({workflow_id: workflow, head_sha: commit}) { return {data: {workflow_runs: runs.get(commit)?.[workflow] ?? []}}; },
        async listJobsForWorkflowRun() { return {data: {jobs: [{name: 'gate', status: 'completed', conclusion: 'success'}]}}; },
      },
    };
    const env = {VERCEL_ENV: 'production', PROJECT_RELEASE_PRODUCTION_ORIGIN: ORIGIN, VERCEL_GIT_REPO_OWNER: 'acme', VERCEL_GIT_REPO_SLUG: 'widgets',
      VERCEL_GIT_COMMIT_SHA: BASE, PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK: HOOK};
    const deps = {
      rpc, github: () => github, project: async () => null,
      acceptance: async () => { throw Error('unused'); }, liveAcceptance: async () => { throw Error('unused'); },
      archiveJson: () => { throw Error('unused'); }, immutableUrl: raw => raw,
      async productionDeploy(url) { assert.equal(url, HOOK); calls++; return answer; },
      async siblingReleases(repository, exceptId) {
        return (await service.query(`select coalesce(jsonb_agg(jsonb_build_object('id', id, 'state', state, 'production_request_head', production_request_head,
          'production_requested_at', production_requested_at)), '[]') as rows from project_releases
          where repository = $1 and state in ('merging', 'live_verifying', 'awaiting_production') and id <> $2`, [repository, exceptId])).rows[0].rows;
      },
      env, now: () => Date.now(), nonce: () => randomUUID().replaceAll('-', ''), policy, startedAt: Date.now(),
    };
    // One tick of the release: nothing it calls is refused and its step does not fail (the release would only log that).
    const tick = async () => {
      const errors = [], log = console.error;
      console.error = (...args) => errors.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' '));
      let result;
      try { result = await advanceProjectRelease(deps); } finally { console.error = log; }
      assert.deepEqual([...refused.splice(0), ...errors], [], 'the database accepted every call of this tick and the step did not fail');
      assert.equal(result.claimed, 1);
      await db.query('update project_releases set next_check_at = now() where id = $1', [id]);
      return result;
    };
    const advance = seconds => db.query(`update project_releases set state_since = state_since - $2::int * interval '1 second',
      awaiting_production_at = awaiting_production_at - $2::int * interval '1 second', production_head_seen_at = production_head_seen_at - $2::int * interval '1 second',
      production_requested_at = production_requested_at - $2::int * interval '1 second',
      production_unanswered_since = production_unanswered_since - $2::int * interval '1 second' where id = $1`, [id, Math.ceil(seconds)]);
    const row = async () => (await service.query('select to_jsonb(r) as r from project_releases r where id = $1', [id])).rows[0].r;
    const statements = async () => Number((await one(db, `select count(*) as n from project_events where project_id = $1 and event = 'project_release_impediment'`, [project])).n);
    const retry = r => Math.min(policy.production.requestRetrySeconds * 2 ** Math.max(0, r.production_head_requests - 1), policy.production.requestRetryMaxSeconds);

    // The merge is recorded: the release waits for production and requests the build itself (its own repository, a usable hook).
    assert.equal((await tick()).state, 'awaiting_production');
    // The default-branch head is the merge: its build is requested; the hook does not accept it (503), which is recorded, not stated.
    await tick();
    let r = await row();
    assert.deepEqual([r.production_head, r.production_request_head, r.production_requests, r.production_request_outcome, r.impediment, calls],
      [INTEGRATION, INTEGRATION, 1, 'down', null, 1]);

    // After a longer gap than one outage spans, the next request that is not accepted starts a new outage: the request is
    // recorded as every request is (so the hook is called), and its answer marks the restart.
    await advance(gap + 60);
    const earlier = (await row()).production_unanswered_since;
    await tick();
    r = await row();
    assert.deepEqual([r.production_requests, r.production_request_outcome, calls], [2, 'down', 2]);
    assert.ok(Date.parse(r.production_unanswered_since) - Date.parse(earlier) >= gap * 1000, 'a new outage starts with this answer');

    // Requests at the retry interval, none further apart than one outage spans, are not accepted; once that lasted the
    // notice period, the outage is stated, keyed by itself, whichever head it spans.
    for (let n = 0; n < 20 && r.impediment?.kind !== 'production_request_failed'; n++) {
      await advance(retry(r));
      await tick();
      r = await row();
    }
    assert.deepEqual([r.impediment?.kind, r.impediment?.key], ['production_request_failed', 'down']);
    assert.equal(r.impediment.detail, `The production build of the default-branch head ${INTEGRATION} could not be requested: the hosting provider answered HTTP 503. `
      + `No request of the deploy hook was accepted since ${r.production_unanswered_since}; the release keeps requesting the build by itself.`);
    assert.ok(Date.parse(r.production_requested_at) - Date.parse(r.production_unanswered_since) > policy.production.noticeSeconds * 1000);

    // A gap does not end an outage that lasted the notice period: the next request continues it, and the statement stands.
    await advance(gap + 60);
    const outage = (await row()).production_unanswered_since, stated = await statements(), requested = calls;
    await tick();
    r = await row();
    assert.deepEqual([r.production_unanswered_since, r.impediment.kind, r.impediment.key, await statements(), calls], [outage, 'production_request_failed', 'down', stated, requested + 1]);

    // The default branch moves to a head whose qualification failed: that head is stated, keyed by it.
    head = LATER;
    runs.set(LATER, {'ci.yml': [run(11, 'ci.yml', LATER, 'failure')], 'migrate.yml': [run(12, 'migrate.yml', LATER, 'success')]});
    await advance(60);
    await tick();
    r = await row();
    assert.deepEqual([r.impediment.kind, r.impediment.key.slice(0, 40), calls], ['production_head_unverified', LATER, requested + 1]);
    // It moves on to a head whose checks still run: during the outage, which lasted the notice period, the outage is
    // stated in place of the moot statement at once, naming the last request (of another head) and its time.
    head = NEWER;
    await advance(60);
    await tick();
    r = await row();
    assert.deepEqual([r.impediment.kind, r.impediment.key, r.production_head, calls], ['production_request_failed', 'down', NEWER, requested + 1]);
    assert.ok(r.impediment.detail.startsWith(`No request of the deploy hook was accepted since ${r.production_unanswered_since}; the last request, for ${INTEGRATION}, `
      + `was at ${r.production_requested_at}, and the release keeps requesting the build by itself. Production runs ${BASE}; the production build of the `
      + `default-branch head ${NEWER} is not requested yet: its checks are still running or not yet started: no qualification run of ${NEWER} exists yet`), r.impediment.detail);
    assert.equal(r.impediment.minimumAction, `Deploy exactly the default-branch head of acme/widgets to production once its own qualification (ci.yml with its gate job), `
      + 'production migration (migrate.yml) and website review (website-reviews.yml, where a push run of it exists) succeeded; the release continues once production runs it.');

    // Its checks succeeded: its build is requested at once; the provider refuses the hook (404), which ends the outage
    // and is stated keyed by the head.
    runs.set(NEWER, {'ci.yml': [run(21, 'ci.yml', NEWER, 'success')], 'migrate.yml': [run(22, 'migrate.yml', NEWER, 'success')]});
    answer = {ok: false, status: 404, reason: 'The deploy hook answered HTTP 404'};
    await advance(60);
    await tick();
    r = await row();
    assert.deepEqual([r.production_request_head, r.production_head_requests, r.production_request_outcome, r.production_unanswered_since, r.impediment.kind,
      r.impediment.key, calls], [NEWER, 1, 'gone', null, 'production_request_failed', NEWER + 'gone', requested + 2]);
    // At the next retry the hook accepts the request: what was stated is resolved at once.
    answer = {ok: true, id: 'job-1', state: 'PENDING'};
    await advance(retry(r));
    await tick();
    r = await row();
    assert.deepEqual([r.production_request_outcome, r.production_unanswered_since, r.impediment.kind, calls], ['requested', null, 'production_pending', requested + 3]);

    // Production runs that head, which contains the merge and is verified: the release goes on to verify production live.
    env.VERCEL_GIT_COMMIT_SHA = NEWER;
    await advance(60);
    assert.equal((await tick()).state, 'live_verifying');
    r = await row();
    assert.deepEqual([r.state, r.production_commit, r.production_url], ['live_verifying', NEWER, ORIGIN + '/']);
    // Every request was recorded before the hook was called, and every answer after it.
    const events = async name => (await db.query('select data from project_events where project_id = $1 and event = $2 order by id', [project, name])).rows.map(e => e.data);
    const requests = await events('project_release_production_requested'), answers = await events('project_release_production_request_result');
    assert.deepEqual([requests.length, answers.length], [calls, calls]);
    assert.deepEqual(answers.map(a => a.refusal ?? a.outcome).slice(-3), ['down', 'gone', 'requested']);
  } finally {
    await service?.end().catch(() => {});
    await stop();
  }
});

// A release that failed is taken up again by the pass of the server itself, with the real release phase and the real
// functions. Only GitHub and the time of the failure are scripted.
test('a failed release of a covered project is tried again by itself, after a growing pause and never against a no', {timeout: 120000}, async () => {
  const load = releasePhase(() => CONTRACT), {advanceProjectRelease} = load('@/lib/projects/release'), {RELEASE_POLICY: policy} = load('@/lib/projects/release-policy');
  const {db, connect, stop} = await cluster();
  let service = null;
  try {
    for (const sql of [FIXTURES, MIGRATION, PRODUCTION_REQUEST]) await db.query(sql);
    await assert.rejects(db.query(WAY_BACK), /The way back of every stop is required first/);
    await db.query('rollback');
    for (const sql of [COVERED, WAY_BACK, WAY_BACK, 'alter role service_role bypassrls']) await db.query(sql);
    service = await connect('postgres');
    await service.query('set role service_role');
    const rpc = async (name, args) => {
      const names = Object.keys(args);
      return (await service.query(`select public.${name}(${names.map((key, i) => `${key} => $${i + 1}`).join(', ')}) as r`, names.map(key => args[key]))).rows[0].r;
    };
    const dispatched = [], logged = [];
    const deps = {
      rpc, github: () => ({repos: {async get() { return {data: {default_branch: 'main'}}; }}, actions: {async createWorkflowDispatch(args) { dispatched.push(args.inputs.phase); }}}),
      project: id => one(db, `select id, status, verified_sha, result, '{"name": "Widgets", "finalContract": {}}'::jsonb as spec from work_projects where id = $1`, [id]),
      env: {VERCEL_ENV: 'production', PROJECT_RELEASE_PRODUCTION_ORIGIN: 'https://widgets.example.com', VERCEL_GIT_REPO_OWNER: 'acme', VERCEL_GIT_REPO_SLUG: 'widgets',
        KATIE_NATIVE_HANDOFF_HMAC_KEY: 'k'.repeat(48)},
      now: () => Date.now(), nonce: () => randomUUID().replaceAll('-', ''), policy, startedAt: Date.now(),
    };
    const pass = async () => {
      const {error, warn} = console;
      console.error = console.warn = (...args) => logged.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' '));
      try { return await advanceProjectRelease(deps); } finally { Object.assign(console, {error, warn}); }
    };
    const row = async project => one(db, 'select * from project_releases where project_id = $1', [project]);
    const past = async (sql, args) => { await db.query('set session_replication_role = replica'); try { await db.query(sql, args); } finally { await db.query('set session_replication_role = origin'); } };
    const texts = async project => (await db.query('select text from published where project_id = $1', [project])).rows.map(r => r.text);
    const word = async (project, said, chat = null) => (await one(db, 'select project_release_word(p.id, p.actor_id, coalesce($3, p.chat_id), $2) as r from work_projects p where p.id = $1', [project, said, chat])).r;
    const stopped = 'Release to production stopped: Widgets.\n\nReason: the qualification did not end.\n\nMinimum action: Try it again.';
    // A finished project whose release failed so long ago, for the so manieth time.
    const failing = async ({covered = true, ago = '1 second', tries = 0, merged = false} = {}) => {
      const project = await seed(db);
      if (covered) await db.query('insert into covered values ($1)', [project]);
      const {id, lease} = (await one(db, 'select project_release_claim(120) as c')).c;
      assert.equal((await row(project)).id, id);
      if (merged) await untilMerged(db, project, id, lease);
      await db.query('select project_release_fail($1, $2, $3, $4, $5)', [id, lease, 'qualification_timeout', {}, stopped]);
      await past('update project_releases set failed_at = now() - $2::interval, retries = $3, attempt = $3 + 1 where id = $1', [id, ago, tries]);
      return project;
    };
    const done = project => past(`with p as (update work_projects set status = 'stopped' where id = $1) update project_releases set next_check_at = 'infinity' where project_id = $1`, [project]);

    // Not before its pause; then the whole release starts again, for the same finished commit.
    const project = await failing({ago: '14 minutes'});
    assert.deepEqual(await texts(project), ['Release to production stopped: Widgets.\n\nReason: the qualification did not end.\n\nThe release is tried again by itself.']);
    assert.deepEqual([(await pass()).claimed, (await row(project)).state, dispatched], [0, 'failed', []]);
    await past(`update project_releases set failed_at = now() - interval '16 minutes' where project_id = $1`, [project]);
    assert.equal((await pass()).claimed, 1);
    let r = await row(project);
    assert.deepEqual([r.state, r.attempt, r.retries, r.verified_sha, r.failure_reason, dispatched], ['integrating', 2, 1, VERIFIED, null, ['integrate']]);
    assert.equal((await texts(project)).at(-1), 'The release is prepared again. The finished work is unchanged.');
    const kept = (await db.query(`select data from project_events where project_id = $1 and event = 'project_release_retried'`, [project])).rows.at(-1)?.data;
    assert.equal(kept?.failureReason, 'qualification_timeout', 'what failed stays in the record');

    // The owner stops it: no further step. A newer version that holds it says so. "Resume" takes it up without a pause.
    assert.equal(await word(project, 'stop', randomUUID()), null, 'only in its own chat');
    assert.equal(await word(project, 'stop'), 'The release is stopped. The finished work is kept. Say "resume" to release it.');
    await db.query(`insert into held values ($1, 'held_by_owner')`, [project]);
    await assert.rejects(db.query('select project_release_project(r, true) from project_releases r where project_id = $1', [project]), /PROJECT_RELEASE_STOPPED/);
    await db.query('select project_release_fail(id, lease, $2, $3, null) from project_releases where project_id = $1 and lease is not null', [project, 'stopped_by_owner', {}]);
    if ((await row(project)).state !== 'failed') {
      const {lease} = (await one(db, `update project_releases set lease = gen_random_uuid(), lease_until = now() + interval '1 minute' where project_id = $1 returning lease`, [project]));
      await db.query('select project_release_fail($1, $2, $3, $4, null)', [r.id, lease, 'stopped_by_owner', {}]);
    }
    await past(`update project_releases set failed_at = now() - interval '30 days' where project_id = $1`, [project]);
    assert.deepEqual([(await pass()).claimed, (await row(project)).state, logged], [0, 'failed', []], 'their no holds, however long, and is no error');
    await db.query(`update held set reason = 'superseded' where project_id = $1`, [project]);
    assert.match(await word(project, 'resume'), /^A newer finished version uses the same files\./);
    await assert.rejects(db.query('select project_release_project(r, true) from project_releases r where project_id = $1', [project]), /PROJECT_RELEASE_SUPERSEDED/);
    await db.query('delete from held');
    await past('update project_releases set failed_at = now() where project_id = $1', [project]);
    assert.equal(await word(project, 'resume'), 'The release goes on. The finished work is unchanged.');
    assert.equal((await pass()).claimed, 1);
    assert.deepEqual([(await row(project)).state, (await row(project)).attempt], ['integrating', 3]);
    await done(project);

    // The pause doubles up to the longest one, and the ninety-ninth attempt is the last one.
    for (const [tries, ago, again] of [[5, '5 hours', false], [5, '361 minutes', true], [12, '7 hours', true], [97, '7 hours', true], [98, '400 days', false]]) {
      const one = await failing({tries, ago});
      const {claimed} = await pass(), after = await row(one);
      assert.deepEqual([claimed, after.state, after.retries, logged], again ? [1, 'integrating', tries + 1, []] : [0, 'failed', tries, []], `${tries} tries, ${ago}`);
      await done(one);
    }

    // Merged and not proven live: it goes on after the merge, and the checks that could not be carried out are looked at again.
    const merged = await failing({ago: '16 minutes', merged: true}), id = (await row(merged)).id;
    for (const purpose of ['release_preview', 'release_production', 'browser_check']) await db.query('insert into deployed_acceptance_units values ($1, $2, $3)', [merged, purpose, 'inconclusive']);
    assert.equal(await word(merged, 'stop'), 'The finished product is already on its way to the live site, so this can no longer be stopped.');
    assert.deepEqual(await rpc('project_release_way_back', {p_first: 900, p_most: 21600}), {tried: [{after: 'qualification_timeout', round: 1, releaseId: id}], failed: []});
    r = await row(merged);
    assert.deepEqual([r.state, r.attempt, r.retries, r.merge_sha], ['merged', 1, 1, INTEGRATION]);
    assert.deepEqual((await db.query('select purpose from deployed_acceptance_units where project_id = $1', [merged])).rows, [{purpose: 'browser_check'}]);
    await done(merged);

    // A project that is not covered keeps every rule: nothing by itself, its text as it was, ten attempts, no word.
    const other = await failing({covered: false, ago: '30 days', tries: 8});
    assert.deepEqual(await texts(other), [stopped]);
    assert.equal((await pass()).claimed, 0);
    assert.equal(await word(other, 'resume'), null);
    await db.query('select project_release_retry($1, $2)', [(await row(other)).id, 'by its operator']);
    const again = (await one(db, 'select project_release_claim(120) as c')).c;
    await db.query('select project_release_fail($1, $2, $3, $4, null)', [again.id, again.lease, 'qualification_timeout', {}]);
    await assert.rejects(db.query('select project_release_retry($1, $2)', [again.id, 'by its operator']), /PROJECT_RELEASE_RETRY_REFUSED/);
    await done(other);

    // One release that cannot be tried again is named in the log and stops no other one.
    const unauthorized = await failing({ago: '3 hours'}), next = await failing({ago: '2 hours'});
    await db.query('delete from benchmark_lifecycle_decisions d using benchmark_lifecycle_proposals p where p.id = d.proposal_id and p.project_id = $1', [unauthorized]);
    assert.equal((await pass()).claimed, 1);
    assert.deepEqual([(await row(unauthorized)).state, (await row(next)).state], ['failed', 'integrating']);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /^\[Projects\] A failed release could not be tried again .*PROJECT_RELEASE_NOT_AUTHORIZED/);
  } finally { await service?.end().catch(() => {}); await stop(); }
});
