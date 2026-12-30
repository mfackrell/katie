// The definition of done and terminal completion on a real PostgreSQL, with the release's own functions:
// the stored release of the organization, the release phase, and the migration exactly as written.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {decide, events, one, pkg, project, scalar, seed, startRelease, stored, tick} from './helpers/negative-outcomes-lifecycle.mjs';

const sql = name => readFileSync('supabase/migrations/' + name, 'utf8');
const MIGRATION = sql('20261229190000_definition_of_done.sql');
const PROOF = sql('20261231000000_completion_requires_production_proof.sql');
const part = (file, from, to) => { const text = sql(file), start = text.indexOf(from); assert.ok(start >= 0, from); return text.slice(start, text.indexOf(to, start) + to.length); };
// The two schedules that take up stopped work, as their own migrations define them.
const SCHEDULES = [part('20261220040000_standing_recovery_precision.sql', 'create or replace function public.project_standing_resume_due()', 'end $function$;'),
  part('20261019130000_autonomous_recovery_control_plane.sql', 'create table if not exists public.recovery_cases', ';').replace(/ references public\.\w+(\(\w+\))?( on delete (cascade|restrict|set null))?/g, ''),
  part('20261019130000_autonomous_recovery_control_plane.sql', 'create function public.discover_recovery_cases()', 'end $$;')].join('\n');
const MESSAGE = 'The owner asks for this in their own words.';
const LIVE = 'a'.repeat(40), MERGE = 'c'.repeat(40);
const definition = (overrides = {}) => ({outcomes: [
  {statements: [1], criteria: ['A signed-in person plays a whole game against the routed opponent.'], verify: [{live: 'play'}]},
  {statements: [2], criteria: ['The page keeps its two-player game.'], verify: [{contract: 'two players'}, {record: 'full_ci'}]}],
context: [], live: [{name: 'play', signedIn: true, steps: [{action: 'goto', path: '/game'}]}], ...overrides});

let release;
before(async () => { release = await startRelease(); });
after(async () => { await release?.stop(); });

async function world({released = false, define = true} = {}) {
  const db = await release.fresh();
  await db.query(sql('20261218200000_project_release_phase.sql'));
  await db.query(sql('20261220080000_release_requests_production_build.sql'));
  await db.query(MIGRATION); await db.query(MIGRATION);
  await db.query(SCHEDULES);
  await db.query(PROOF); await db.query(PROOF);
  const ids = await seed(db, {shape: 'direct', state: null});
  await stored(db, 'select public.fixture_failed_deployed_check($1)', [ids]);
  await stored(db, 'delete from public.deployed_acceptance_units');
  await stored(db, `update public.work_projects set status='${released ? 'completed' : 'verifying'}',phase='assessment',active_mission_id=null,lease=null,lease_until=null,
    preview=jsonb_set(coalesce(preview,'{}'),'{browserAcceptance}',jsonb_build_object('passed',true,'headSha',verified_sha,'contractHash',$2::text)) where id=$1`, [ids.project, 'e'.repeat(64)]);
  const p = await project(db, ids.project), id = randomUUID(), lease = randomUUID();
  if (define) await db.query('select public.project_definition_amend($1,$2,$3,$4)', [p.id, definition(), MESSAGE, 'first definition']);
  // The release has proven everything up to production; its rows are written as stored records.
  const live = {passed: true, headSha: LIVE, projectId: p.id, contractHash: 'e'.repeat(64), checks: []};
  const columns = {id, project_id: p.id, verified_sha: p.verified_sha, scope_hash: p.approved_hash, contract_hash: 'e'.repeat(64), task_id: randomUUID(),
    issue_number: 41, repository: 'acme/widgets', scope_prefixes: ['app/feature/'], authorization_id: randomUUID(), target: 'production', development_run_id: '9001',
    state: released ? 'released' : 'live_verifying', dispatch_phase: 'merge', dispatch_nonce: '1'.repeat(32), dispatched_at: new Date(), default_branch: 'main',
    base_sha: 'b'.repeat(40), integration_branch: 'release/' + p.id.replaceAll('-', '').slice(0, 8) + '-' + p.verified_sha.slice(0, 12), integration_sha: MERGE, pr_number: 5,
    qualification_run_id: 3, qualification_conclusion: 'success', preview_deployment_id: 7, preview_status_id: 8, preview_url: 'https://x-abcdefghi-t.vercel.app/',
    preview_acceptance: {passed: true, headSha: MERGE, projectId: p.id, contractHash: 'e'.repeat(64)}, merge_sha: MERGE, migration_run_id: 4, migration_conclusion: 'success',
    production_commit: LIVE, production_url: 'https://widgets.example.com/', awaiting_production_at: new Date(), live_verifying_at: new Date(),
    ...(released ? {live_acceptance: live, released_at: new Date(), published_at: new Date(), issue_comment_id: 9, issue_closed_at: new Date(), closed_at: new Date()} : {lease, lease_until: new Date(Date.now() + 6e5)})};
  const names = Object.keys(columns);
  await stored(db, `insert into public.project_releases(${names.join(',')}) values(${names.map((_, i) => '$' + (i + 1)).join(',')})`,
    names.map(n => ['live_acceptance', 'preview_acceptance', 'scope_prefixes'].includes(n) ? JSON.stringify(columns[n]) : columns[n]));
  const hash = define ? await scalar(db, 'select definition_hash from public.project_definitions where project_id=$1 order by version desc limit 1', [p.id]) : null;
  const acceptance = ({play = true, two = true, of = hash} = {}) => ({...live, url: 'https://widgets.example.com/game',
    checks: [{name: 'two players', passed: two}], definition: {hash: of, live: [{name: 'play', passed: play}]}});
  const finish = a => db.query("select public.project_release_transition($1,$2,'released',$3,null)", [id, lease, {acceptance: a}]);
  const back = (a, findings = ['play: the opponent never answered']) => scalar(db, 'select public.project_release_return($1,$2,$3) r', [id, lease, {acceptance: a, findings}]);
  return {db, ids, id, lease, acceptance, finish, back, p, row: () => one(db, 'select * from public.project_releases where id=$1', [id]),
    stage: async () => scalar(db, 'select public.project_lifecycle($1) l', [p.id])};
}

test('an incomplete definition is refused by the database, whoever writes it', async () => {
  const w = await world({define: false});
  const [first, second] = definition().outcomes;
  for (const [bad, reason] of [[definition({outcomes: []}), /no outcome is defined/], [definition({live: []}), /no check on production/],
    [definition({outcomes: [{...first, criteria: []}, second]}), /outcome 1 has no acceptance criterion/], [definition({outcomes: [first, {...second, verify: []}]}), /outcome 2 has no verification/],
    [definition({outcomes: [{...first, verify: [{live: 'other'}]}]}), /unknown live check/], [definition({outcomes: [{...first, verify: [{record: 'screenshot'}]}]}), /unknown record/],
    [definition({outcomes: [second]}), /proves no outcome/]])
    await assert.rejects(w.db.query('select public.project_definition_amend($1,$2,$3,null)', [w.p.id, bad, MESSAGE]), reason);
  await assert.rejects(w.db.query('select public.project_definition_amend($1,$2,$3,null)', [w.p.id, definition(), ' ']), /AMENDMENT_REFUSED/, 'only with the words of the owner');
});

test('the definition keeps the request verbatim and never changes; a new version needs the words of the owner', async () => {
  const w = await world();
  const d = await one(w.db, 'select * from public.project_definitions where project_id=$1', [w.p.id]);
  assert.equal(d.owner_request, w.p.objective + (w.p.clarifications ? '\n' + w.p.clarifications : ''));
  assert.equal(d.owner_message, MESSAGE);
  await assert.rejects(w.db.query('update public.project_definitions set definition=$1', [definition()]), /HISTORY_IMMUTABLE/);
  await assert.rejects(w.db.query('delete from public.project_definitions'), /HISTORY_IMMUTABLE/);
});

test('the approval of a scope freezes its definition', async () => {
  const w = await world({define: false});
  await stored(w.db, `update public.work_projects set status='running',spec=spec||jsonb_build_object('definitionOfDone',$2::jsonb) where id=$1`, [w.p.id, definition()]);
  await w.db.query('alter table public.work_projects disable trigger user');
  await w.db.query('alter table public.work_projects enable trigger project_definition_freeze');
  await w.db.query('update public.work_projects set approved_hash=$2 where id=$1', [w.p.id, '9'.repeat(64)]);
  const d = await one(w.db, 'select * from public.project_definitions where project_id=$1', [w.p.id]);
  assert.deepEqual([d.version, d.source, d.scope_hash], [1, 'approved_specification', '9'.repeat(64)]);
});

test('a release completes only once production has proven every outcome', async () => {
  const w = await world();
  assert.equal((await w.stage()).stage, 'deployed');
  await assert.rejects(w.finish({...w.acceptance(), definition: undefined}), /OUTCOMES_UNPROVEN: R1/, 'the contract alone proves no live outcome');
  await assert.rejects(w.finish(w.acceptance({play: false})), /OUTCOMES_UNPROVEN: R1/);
  await assert.rejects(w.finish(w.acceptance({two: false})), /OUTCOMES_UNPROVEN: R2/, 'a partial result is no completion');
  await assert.rejects(w.finish(w.acceptance({of: '0'.repeat(64)})), /OUTCOMES_UNPROVEN: R1/, 'results for another definition prove nothing');
  assert.equal((await project(w.db, w.p.id)).status, 'verifying', 'no refused result completed it');
  await w.finish(w.acceptance());
  const done = await project(w.db, w.p.id);
  assert.deepEqual([done.status, done.lease], ['completed', null], 'the recorded proof completes it, by itself');
  assert.equal((await events(w.db, w.p.id, 'project_completed'))[0].data.productionCommit, LIVE);
  const l = await w.stage();
  assert.equal(l.stage, 'complete');
  assert.deepEqual(l.outcomes.map(o => [o.id, o.proven]), [['R1', true], ['R2', true]]);
  assert.equal(l.productionCommit, LIVE);
});

test('without a definition nothing completes', async () => {
  const w = await world({define: false});
  await assert.rejects(w.finish(w.acceptance()), /DEFINITION_MISSING/);
});

test('a failure on production goes back to the package manager with its findings, once per outcome', async () => {
  const w = await world();
  const answer = await w.back(w.acceptance({play: false}));
  assert.deepEqual([answer.returned, answer.unmet, answer.packageId], [true, ['R1'], w.ids.package]);
  const r = await w.row();
  assert.deepEqual([r.state, r.failure_reason], ['failed', 'live_acceptance_failed']);
  assert.ok(r.closed_at);
  assert.deepEqual((await pkg(w.db, w.ids.package)).findings, ['play: the opponent never answered']);
  assert.equal((await events(w.db, w.p.id, 'package_reopened_by_independent_failure')).length, 1);
  assert.equal((await project(w.db, w.p.id)).status, 'running');
  const asked = await tick(w.db);
  assert.equal(asked.schedule.nodeId, w.ids.manager);
  await decide(w.db, [{action: 'repair_package', packageId: w.ids.package}]);
  await tick(w.db);
  assert.equal((await project(w.db, w.p.id)).phase, 'development');
  assert.equal((await pkg(w.db, w.ids.package)).status, 'queued');

  // The repaired head reaches production and fails the same outcome: no third round.
  await stored(w.db, `update public.work_projects set status='verifying',phase='assessment',active_mission_id=null where id=$1`, [w.p.id]);
  await stored(w.db, `update public.project_releases set state='live_verifying',failure_reason=null,failure_evidence=null,failed_from=null,failed_at=null,closed_at=null,
    lease=$2,lease_until=now()+interval '5 minutes' where id=$1`, [w.id, w.lease]);
  assert.deepEqual(await w.back(w.acceptance({play: false})), {returned: false, limit: 'repeated', unmet: ['R1']});
  assert.equal((await project(w.db, w.p.id)).status, 'verifying');
  assert.equal((await w.row()).state, 'live_verifying', 'the caller states the stop');
});

const FORBIDDEN = /COMPLETION_UNPROVEN/;
const claimComplete = (w, client = w.db) => client.query("update public.work_projects set status='completed' where id=$1", [w.p.id]);

test('nothing but the proof writes the status completed: no worker, manager, recovery or direct update', async () => {
  const w = await world();
  await assert.rejects(claimComplete(w), FORBIDDEN, 'deployed, not proven');
  for (const status of ['running', 'blocked', 'paused', 'awaiting_input', 'stopped', 'failed']) {
    await stored(w.db, 'update public.work_projects set status=$2 where id=$1', [w.p.id, status]);
    await assert.rejects(claimComplete(w), FORBIDDEN, status);
  }
  await stored(w.db, "update public.work_projects set status='verifying' where id=$1", [w.p.id]);
  // A release row that says released, with evidence that is partial, of another revision, or of another definition.
  const set = acceptance => stored(w.db, "update public.project_releases set state='released',released_at=now(),live_acceptance=$2 where id=$1", [w.id, acceptance]);
  for (const [bad, why] of [[w.acceptance({play: false}), 'a failed check'], [w.acceptance({two: false}), 'a partial result'],
    [{...w.acceptance(), definition: undefined}, 'missing live checks'], [w.acceptance({of: '0'.repeat(64)}), 'another definition'],
    [{...w.acceptance(), headSha: '9'.repeat(40)}, 'another revision'], [{...w.acceptance(), passed: false}, 'not passed'],
    [{...w.acceptance(), projectId: randomUUID()}, 'another project']]) {
    await set(bad); await assert.rejects(claimComplete(w), FORBIDDEN, why);
  }
  await set(w.acceptance());
  await stored(w.db, 'update public.work_projects set verified_sha=$2 where id=$1', [w.p.id, '8'.repeat(40)]);
  await assert.rejects(claimComplete(w), FORBIDDEN, 'the proof is of other work');
  await stored(w.db, 'update public.work_projects set verified_sha=$2 where id=$1', [w.p.id, w.p.verified_sha]);
  await claimComplete(w);
  await assert.rejects(w.db.query("insert into public.work_projects select (jsonb_populate_record(p,jsonb_build_object('id',gen_random_uuid(),'request_id','new'))).* from public.work_projects p where id=$1", [w.p.id]), FORBIDDEN);
});

test('a second failure of the same requirement leaves the project blocked and incomplete until its release is retried', async () => {
  const w = await world();
  await stored(w.db, `insert into public.project_reopenings(project_id,kind,release_id,head_sha,definition_hash,unmet,reason)
    select $1,'production_failure',gen_random_uuid(),repeat('7',40),definition_hash,'{R1}','the first failure' from public.project_definitions where project_id=$1`, [w.p.id]);
  assert.equal((await w.back(w.acceptance({play: false}))).limit, 'repeated');
  await w.db.query("select public.project_release_fail($1,$2,'live_acceptance_failed','{}','The release stopped.')", [w.id, w.lease]);
  const stopped = await project(w.db, w.p.id);
  assert.equal(stopped.status, 'blocked');
  assert.match(stopped.detail, /^Not complete/);
  assert.equal((await w.stage()).stage, 'release_blocked');
  assert.equal(await scalar(w.db, 'select status from public.fixture_published where project_id=$1 order by at desc limit 1', [w.p.id]), 'blocked', 'the notification says so');
  // Neither a schedule, a recovery nor a plain resume moves it.
  await scalar(w.db, 'select public.project_standing_resume_due() r');
  await scalar(w.db, 'select public.discover_recovery_cases() r');
  assert.equal(await scalar(w.db, 'select count(*)::int from public.recovery_cases where source_id=$1', [w.p.id]), 0);
  assert.equal(await scalar(w.db, 'select public.claim_work_project() c'), null);
  assert.equal((await scalar(w.db, "select public.control_work_project($1,$2,$3,'resume') r", [w.p.id, w.p.actor_id, w.p.chat_id])).status, 'blocked');
  await assert.rejects(w.db.query("update public.work_projects set status='running' where id=$1", [w.p.id]), /RELEASE_ESCALATED/);
  await assert.rejects(claimComplete(w), FORBIDDEN);
  await stored(w.db, 'create or replace function public.project_release_authorization(p_project uuid) returns uuid language sql as $$select gen_random_uuid()$$');
  await w.db.query("select public.project_release_retry($1,'its cause is resolved')", [w.id]);
  assert.equal((await project(w.db, w.p.id)).status, 'verifying');
});

test('a project recorded as completed without the proof is corrected and keeps its records', async () => {
  const w = await world();
  await stored(w.db, "update public.work_projects set status='completed' where id=$1", [w.p.id]);
  const release = await w.row();
  await w.db.query(PROOF);
  assert.equal((await project(w.db, w.p.id)).status, 'blocked');
  assert.equal((await events(w.db, w.p.id, 'project_completion_corrected')).length, 1);
  assert.deepEqual(await w.row(), release);
  const proven = await world();
  await proven.finish(proven.acceptance());
  const before = await project(proven.db, proven.p.id);
  await proven.db.query(PROOF);
  assert.deepEqual(await project(proven.db, proven.p.id), before, 'a proven one is left as it is');
});

test('a result that proves everything, or carries no finding, returns nothing', async () => {
  const w = await world();
  await assert.rejects(w.back(w.acceptance()), /EVIDENCE_INVALID/);
  await assert.rejects(w.back(w.acceptance({play: false}), []), /EVIDENCE_INVALID/);
});

test('a completed project cannot be started again by any process, only by the recorded reasons', async () => {
  const w = await world();
  await w.finish(w.acceptance());
  for (const status of ['running', 'verifying', 'blocked', 'stopped', 'paused'])
    await assert.rejects(w.db.query('update public.work_projects set status=$2 where id=$1', [w.p.id, status]), /COMPLETION_TERMINAL/, status);
  assert.equal(await scalar(w.db, 'select public.claim_work_project() c'), null, 'the worker claims nothing');
  await scalar(w.db, 'select public.project_standing_resume($1,null) r', [w.p.id]);
  await scalar(w.db, 'select public.project_standing_resume_due() r');
  await scalar(w.db, 'select public.discover_recovery_cases() r');
  await assert.rejects(w.db.query("select public.control_work_project($1,$2,$3,'resume')", [w.p.id, w.p.actor_id, w.p.chat_id]), /unavailable/);
  assert.equal((await project(w.db, w.p.id)).status, 'completed', 'the scheduled resume leaves it completed');
  await assert.rejects(w.db.query("update public.project_releases set state='awaiting_production',retries=retries+1 where id=$1", [w.id]), /TERMINAL|IMMUTABLE/);
});

test("the owner's amendment verifies a finished release again and keeps its earlier record", async () => {
  const w = await world({released: true, define: false});
  const before = (await w.row()).live_acceptance;
  const answer = await scalar(w.db, 'select public.project_definition_amend($1,$2,$3,$4) r', [w.p.id, definition(), MESSAGE, 'its evidence proved only a label']);
  assert.equal(answer.reverification, true);
  const r = await w.row();
  assert.deepEqual([r.state, r.closed_at, r.live_acceptance, r.merge_sha, r.retries], ['awaiting_production', null, null, MERGE, 1]);
  assert.deepEqual((await events(w.db, w.p.id, 'project_release_reverification'))[0].data.previousAcceptance, before);
  assert.equal((await project(w.db, w.p.id)).status, 'verifying', 'not complete until the new definition is proven, and no work starts');
  assert.equal((await w.stage()).stage, 'ready_for_deployment');
});

test('the server role reads the records and uses the four functions, and writes nothing directly', async () => {
  const w = await world();
  await w.db.query('set role service_role');
  try {
    await w.db.query('select * from public.project_definitions');
    await w.db.query('select public.project_lifecycle($1)', [w.p.id]);
    for (const q of ["insert into public.project_reopenings(project_id,kind,head_sha,reason) values(gen_random_uuid(),'owner',repeat('a',40),'x')",
      "insert into public.owner_live_check_grants(owner_id,source) values(gen_random_uuid(),'x')",
      "select public.project_definition_insert(gen_random_uuid(),'{}','owner_amendment','x','x')"]) await assert.rejects(w.db.query(q), /permission denied/);
  } finally { await w.db.query('reset role'); }
});
