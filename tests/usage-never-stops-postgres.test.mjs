import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, decide, failSession, claimAssignment, elapse, resume, capacity, passedChecks, project, node, pkg, events, contractHash, one, scalar}
  from './helpers/negative-outcomes-lifecycle.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// A lead sizes the work it hands out before anyone has done it: tokens for a contract, a worker, a package, a mission. The
// release refused every call, contract, package, repair and resume beyond one of those guesses, and stopped the project when
// a call used more than it had reserved. For a covered project of an organization usage is recorded and refuses none of
// them (project_usage_metered); a project that is not covered keeps every limit. This suite runs the release's own
// definitions (tests/fixtures/negative-outcomes-release.sql and usage-never-stops-release.sql) with the migration exactly
// as written: each limit is reached once in a covered project and once in one that is not. Synthetic projects only; no
// real identifiers.
const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const migration = readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort()
  .filter(file => readFileSync(new URL(file, migrationDir), 'utf8').includes('create or replace function public.project_usage_metered(')).at(-1);
const sql = migration ? readFileSync(new URL(migration, migrationDir), 'utf8') : '';
// The later file that corrects its pause of a lead and its resume of a refused job.
const corrections = readdirSync(migrationDir).filter(file => file.endsWith('.sql') && file !== migration).sort()
  .filter(file => readFileSync(new URL(file, migrationDir), 'utf8').includes('create or replace function public.project_org_management_resting(')).at(-1);
const corrected = corrections ? readFileSync(new URL(corrections, migrationDir), 'utf8') : '';
const ledger = readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8');
const CREATED = ['project_call_abandoned', 'project_lifecycle_context_limit', 'project_org_management_resting', 'project_usage_metered'];
const PATCHED = ['benchmark_dollar_settlement', 'benchmark_finish_mission_call', 'benchmark_reconcile_uncertain_mission_call', 'claim_project_dispatch',
  'developer_dollar_admission', 'developer_lifecycle_snapshot', 'finish_work_project_lifecycle', 'mission_call_capacity', 'project_org_call_guard', 'project_org_call_settlement',
  'project_org_decide_hierarchy', 'project_org_initial_native_package_limits', 'project_org_lifecycle_rerun_eligible', 'project_org_native_guard', 'project_org_native_settlement',
  'project_org_package_repair_availability', 'project_org_package_repair_capacity', 'project_org_remaining_tokens', 'project_org_review_token_plan',
  'project_org_schedule_hierarchy', 'project_package_admission', 'project_package_command', 'project_package_settlement', 'project_settle_unknown_calls',
  'project_smart_admit', 'project_smart_contract', 'project_standing_resume', 'project_standing_resume_due', 'recover_bounded_game_review', 'recover_mission_credit_failure',
  'recover_project_development_dispatch', 'retry_game_specification', 'retry_project_review', 'specification_call_capacity', 'try_reserve_mission_capacity'];
const MODEL = 'openai:fixture-model';
const SETTLED = 'Actual provider usage exceeded reserved authority; receipt preserved for reconciliation.';

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

// A synthetic project on the release, with or without the migration. Its verified model has a rate, so every call is
// recorded with its exposure.
async function scenario({shape = 'direct', covered = true, state = null, contracted = true, changed = true} = {}) {
  const db = await release.fresh();
  await db.query(ledger);
  if (changed) { await db.query(sql); if (changed !== 'uncorrected') await db.query(corrected); }
  const ids = await seed(db, {shape, covered, state, contracted});
  await stored(db, `insert into public.model_registry(provider_name,model_id,normalized_model_id,pricing_status,pricing_verified_at,
    pricing_input_per_1m,pricing_output_per_1m) values('openai','fixture-model','fixture-model','verified',now(),3,15)`);
  return {db, ids};
}
// Runs `act` after the given records changed, and takes everything back. A refusal is returned as its message.
async function trial(db, changes, act) {
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    for (const [statement, ...args] of changes) await db.query(statement, args);
    await db.query('set local session_replication_role=origin');
    return await act();
  } catch (error) {
    if (!error.code) throw error;
    return error.message;
  } finally { await db.query('rollback'); }
}
const later = hours => new Date(Date.now() + hours * 3600e3).toISOString();
const metered = (db, id) => scalar(db, 'select public.project_usage_metered($1) m', [id]);
const reserve = (db, claim, tokens, routing = false) => scalar(db, 'select public.try_reserve_mission_capacity($1,$2,gen_random_uuid(),$3,$4,$5) r',
  [claim.job.id, claim.job.lease, MODEL, tokens, routing]);

test('the migration adds four read functions, changes the named rules, runs twice and leaves anything unexpected alone', async () => {
  assert.ok(migration, 'the migration exists');
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.doesNotMatch(sql, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b/im, 'no record and no other object is changed');
  const {db} = await scenario({changed: false});
  const definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  // As in production: a new function would be executable by the API roles unless the migration names each of them.
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(sql);
  const first = await definitions();
  const names = keys => keys.map(key => first[key][0]).sort();
  assert.deepEqual(names(Object.keys(first).filter(key => !old[key])), CREATED);
  assert.deepEqual(names(Object.keys(first).filter(key => old[key] && old[key][1] !== first[key][1])), PATCHED);
  for (const key of Object.keys(old)) assert.deepEqual(first[key].slice(2), old[key].slice(2), key + ' keeps its privileges and settings');
  for (const [name, args] of [['project_usage_metered', 'uuid'], ['project_lifecycle_context_limit', 'uuid'], ['project_call_abandoned', 'uuid'], ['project_org_management_resting', 'uuid,uuid,uuid']]) {
    for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
      assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3) p', [role, `public.${name}(${args})`, 'execute']), allowed, name + ' ' + role);
    }
  }
  await db.query(sql);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');

  // A function that does not carry the statement exactly once stops the migration, and nothing of it stays.
  const other = (await scenario({changed: false})).db;
  const admission = await scalar(other, "select pg_get_functiondef('public.project_package_admission(uuid,bigint,numeric)'::regprocedure) d");
  assert.equal(admission.split('+p_tokens>w.token_limit').length, 2);
  await other.query(admission.replace('+p_tokens>w.token_limit', '+p_tokens>=w.token_limit'));
  const before = await scalar(other, "select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) m from pg_proc where pronamespace='public'::regnamespace and prokind='f'");
  await assert.rejects(other.query(sql), /Unexpected definition of project_package_admission: the statement to change occurs 0 times/);
  await other.query('rollback');
  assert.equal(await scalar(other, "select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) m from pg_proc where pronamespace='public'::regnamespace and prokind='f'"), before);
});

test('usage is a record only for a covered project of an organization without controls of its own', async () => {
  const {db, ids} = await scenario();
  const answer = (...changes) => trial(db, changes, () => metered(db, ids.project));
  assert.equal(await metered(db, ids.project), true);
  assert.equal(await answer(['update public.developer_standing_authorizations set revoked_at=now()']), false, 'a withdrawn authorization');
  assert.equal(await answer(['update public.work_projects set organization_version=0,max_missions=16 where id=$1', ids.project]), false, 'a project without an organization');
  assert.equal(await answer([`insert into public.project_provider_execution(project_id,owner_id,objective_hash,deadline)
    values($1,$2,repeat('a',64),now()+interval '1 hour')`, ids.project, ids.owner]), false, 'a trial with the provider');
  assert.equal(await answer([`insert into public.benchmark_full_project_bindings(project_id,trial_id,account_id,benchmark_contract_hash,baseline_sha,model)
    values($1,gen_random_uuid(),gen_random_uuid(),repeat('a',64),repeat('b',40),'gpt-5.3-codex')`, ids.project]), false, 'a benchmark project');
  assert.equal(await metered(db, ids.agents.director), false, 'an unknown project');
  const other = await scenario({covered: false});
  assert.equal(await metered(other.db, other.ids.project), false, 'a project that is not covered');
});

// Every figure that bounds one call of an assignment, reached: [what is reached, the changed records, the release's refusal].
const REACHED = ids => [
  ['the calls of the mission', [['update public.agent_missions set calls=max_calls where id=$1', ids.lifecycle.mission]], false],
  ['the tokens of the mission', [['update public.agent_missions set actual_tokens=token_allowance where id=$1', ids.lifecycle.mission]], false],
  ['the tokens of the project', [['update public.agent_missions set actual_tokens=600000 where id=$1', ids.developmentMission]], false],
  ['the tokens of the contract', [['update public.project_worker_contracts set token_limit=40000 where id=$1', ids.lifecycle.contract]], 'SMART cumulative token authority exhausted'],
  ['the tokens of the worker', [['update public.project_organization_nodes set token_limit=40000 where id=$1', ids.reviewer]], 'Delegated resource authority exhausted'],
  ['the tokens of its lead', [['update public.project_organization_nodes set token_limit=40000 where id=$1', ids.manager]], 'Delegated resource authority exhausted'],
  ['the exposure of one call', [['update public.project_organization_authority set per_call_microusd=1 where project_id=$1', ids.project]], 'Organization monetary ceiling exceeded'],
  ['the exposure of the project', [['update public.project_organization_authority set per_call_microusd=1,ceiling_microusd=1 where project_id=$1', ids.project]], 'Organization monetary ceiling exceeded'],
];
async function reviewing(covered) {
  const {db, ids} = await scenario({covered, state: 'queued'});
  await stored(db, 'update public.project_worker_contracts set token_limit=500000 where id=$1', [ids.lifecycle.contract]);
  await tick(db);
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review);
  return {db, ids, claim};
}
test('no recorded usage refuses a call of a covered project; without the coverage each figure refuses as before', async () => {
  for (const covered of [true, false]) {
    const {db, ids, claim} = await reviewing(covered);
    assert.equal(await trial(db, [], () => reserve(db, claim, 50000)), true, 'nothing is reached');
    const reached = REACHED(ids);
    for (const [what, changes, refusal] of reached) {
      assert.equal(await trial(db, changes, () => reserve(db, claim, 50000)), covered ? true : refusal, what);
      const room = await trial(db, changes, () => capacity(db, claim));
      assert.equal(room.authorized, true);
      if (covered) assert.deepEqual([room.metered, room.remainingTokens, room.sharedRemainingTokens, room.callsRemaining > 0], [true, 120000, 120000, true], what);
      else assert.equal('metered' in room, false, what);
    }
    const all = reached.flatMap(([, changes]) => changes);
    assert.equal(await trial(db, all, () => reserve(db, claim, 50000)), covered);
    assert.equal(await trial(db, [['update public.agent_missions set routing_calls=max_calls*3 where id=$1', ids.lifecycle.mission]], () => reserve(db, claim, 50000, true)), covered,
      'the calls that select a model');
    const room = await trial(db, [...all, ['update public.agent_missions set routing_calls=max_calls*3 where id=$1', ids.lifecycle.mission]], () => capacity(db, claim));
    assert.deepEqual([room.remainingTokens, room.callsRemaining, room.routingCallsRemaining], covered ? [120000, 1, 1] : [0, 0, 0]);

    // What is no figure of usage refuses a covered project's call too.
    for (const [what, changes, tokens] of [
      ['more than one call can hold', [], 120001],
      ['a project that waits', [["update public.work_projects set status='paused' where id=$1", ids.project]], 1000],
      ['a mission past its deadline', [["update public.agent_missions set deadline=now()-interval '1 minute' where id=$1", ids.lifecycle.mission]], 1000],
      ['another lease', [['update public.mission_assignments set lease=gen_random_uuid() where id=$1', ids.lifecycle.review]], 1000],
      ['a worker past its deadline', [["update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", ids.reviewer]], 1000],
      ['a worker that is not active', [["update public.project_organization_nodes set status='blocked' where id=$1", ids.reviewer]], 1000],
      ['a rate that was not verified for a day', [["update public.model_registry set pricing_verified_at=now()-interval '25 hours'"]], 1000],
    ]) assert.notEqual(await trial(db, changes, () => reserve(db, claim, tokens)), true, what);
  }
});

test('a call that used more than it had reserved is recorded and does not stop a covered project', async () => {
  for (const covered of [true, false]) {
    const {db, ids, claim} = await reviewing(covered);
    assert.equal(await reserve(db, claim, 50000), true);
    await db.query("update public.mission_calls set status='completed',actual_tokens=90000 where job_id=$1", [claim.job.id]);
    const call = await one(db, 'select * from public.mission_calls where job_id=$1', [claim.job.id]);
    assert.deepEqual([call.actual_tokens, Number(call.organization_exposure_microusd)], [90000, 90000 * 15], 'the usage is recorded');
    const p = await project(db, ids.project);
    assert.equal(p.status, covered ? 'running' : 'blocked');
    if (!covered) assert.equal(p.detail, SETTLED);
    assert.equal((await events(db, ids.project, 'usage_stop')).length, covered ? 0 : 1);
    assert.deepEqual((await events(db, ids.project, 'usage_above_reservation')).map(e => e.data),
      covered ? [{callId: call.id, reservedTokens: 50000, actualTokens: 90000}] : [], 'the history of the project names the call');
  }
});

test('a covered project that an earlier release stopped for its recorded usage continues by itself', async () => {
  for (const changed of [true, false]) {
    const {db, ids, claim} = await (async () => {
      const {db, ids} = await scenario({state: 'queued', changed});
      await tick(db);
      return {db, ids, claim: await claimAssignment(db)};
    })();
    assert.equal(await reserve(db, claim, 20000), true);
    await stored(db, "update public.mission_calls set status='completed',actual_tokens=30000,organization_exposure_microusd=450000 where job_id=$1", [claim.job.id]);
    await stored(db, "update public.mission_assignments set status='queued',lease=null,lease_until=null where id=$1", [claim.job.id]);
    await stored(db, 'update public.project_organization_authority set per_call_microusd=1,ceiling_microusd=1 where project_id=$1', [ids.project]);
    await stored(db, "update public.work_projects set status='blocked',detail=$2,lease=null,lease_until=null where id=$1", [ids.project, SETTLED]);
    await stored(db, `insert into public.project_events(project_id,event,data) select $1,'usage_stop',jsonb_build_object('callId',c.id,'previousStatus','running',
      'previousDetail',null,'reservedTokens',c.reserved_tokens,'actualTokens',c.actual_tokens) from public.mission_calls c where c.job_id=$2`, [ids.project, claim.job.id]);
    await elapse(db, ids.project, 70);
    const answer = await resume(db, ids.project);
    assert.equal(answer?.resumed === true, changed, JSON.stringify(answer));
    assert.equal((await project(db, ids.project)).status, changed ? 'running' : 'blocked');
  }
});

// The work a lead of a hierarchy has to commission, whose sessions fail every time: which manager each session belongs to.
async function refusedSessions({covered = true, changed = true} = {}) {
  const {db, ids} = await scenario({shape: 'hierarchy', covered, state: 'queued', contracted: false, changed});
  // Research work: the outcome of the phase does not ask the Director by itself.
  await stored(db, "update public.work_projects set phase='research' where id=$1", [ids.project]);
  await stored(db, "update public.agent_missions set project_kind='research' where id=$1", [ids.lifecycle.mission]);
  const who = id => id === ids.manager ? 'manager' : id === ids.root ? 'Director' : id;
  const turn = async () => { const asked = await tick(db); return asked.schedule?.nodeId ? who(asked.schedule.nodeId) : asked.action === 'block' ? 'blocked' : 'nobody'; };
  // One session of the manager that is refused, and the pass that records it.
  const refused = async () => { const asked = await turn(); if (asked !== 'manager') return asked; await failSession(db); await tick(db); return asked; };
  return {db, ids, turn, refused};
}
const escalations = (db, ids) => scalar(db, "select count(*)::int n from public.project_organization_exceptions where project_id=$1 and origin_id=$2", [ids.project, ids.manager]);

test('a manager whose decisions are refused is asked again after a growing interval, and its superior first', async () => {
  const {db, ids, turn, refused} = await refusedSessions();
  assert.deepEqual([await refused(), await refused()], ['manager', 'manager']);
  assert.equal(await escalations(db, ids), 1);
  assert.equal(await turn(), 'Director', 'the matter is with the superior, although the work still waits for the manager');
  // The superior decides without ending it.
  const [open] = (await db.query("select id from public.project_organization_exceptions where project_id=$1 and status='open'", [ids.project])).rows;
  await decide(db, [{action: 'escalate', exceptionId: open.id}]);
  await tick(db);
  assert.equal(await turn(), 'nobody', 'the manager rests');
  assert.match((await project(db, ids.project)).detail, /asked again after a growing interval/);
  assert.equal((await project(db, ids.project)).status, 'running');
  await elapse(db, ids.project, 4);
  await stored(db, "update public.agent_missions set updated_at=updated_at-interval '4 minutes' where project_id=$1", [ids.project]);
  assert.equal(await turn(), 'nobody');
  await stored(db, "update public.agent_missions set updated_at=updated_at-interval '2 minutes' where project_id=$1", [ids.project]);
  assert.equal(await refused(), 'manager', 'after five minutes it is asked again');

  // Every further pair of refused sessions doubles the interval, up to half an hour: below the time after which a project
  // without progress stops. No round is the last one.
  const resting = async minutes => trial(db, [["update public.agent_missions set updated_at=now()-$2*interval '1 minute' where project_id=$1 and project_kind='management'", ids.project, minutes]],
    () => scalar(db, 'select public.project_org_management_resting($1,$2,$3) r', [ids.project, ids.manager, ids.lifecycle.mission]));
  const session = async () => stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at,updated_at)
    select gen_random_uuid(),objective,team,'blocked',token_allowance,deadline,project_id,project_kind,project_evidence,now(),now() from public.agent_missions
    where project_id=$1 and project_kind='management' and status='blocked' and project_evidence->>'organizationNodeId'=$2 limit 1`, [ids.project, ids.manager]);
  // How many minutes after the latest refusal the manager still rests, by the number of its refused sessions in a row.
  const rests = [];
  for (let failed = 3; failed <= 10; failed++) {
    let last = 0;
    for (const minutes of [4, 6, 9, 11, 19, 21, 29, 31]) if (await resting(minutes)) last = minutes;
    rests.push([failed, last]);
    await session();
  }
  assert.deepEqual(rests, [[3, 4], [4, 9], [5, 9], [6, 19], [7, 19], [8, 29], [9, 29], [10, 29]]);

  // A word of the owner ends the interval at once.
  assert.equal(await resting(1), true);
  await db.query("insert into public.project_events(project_id,event,data) values($1,'note','{}')", [ids.project]);
  assert.equal(await scalar(db, 'select public.project_org_management_resting($1,$2,$3) r', [ids.project, ids.manager, ids.lifecycle.mission]), false);
  assert.equal(await scalar(db, 'select public.project_org_management_resting($1,$2,$3) r', [ids.project, ids.root, ids.lifecycle.mission]), false,
    'the root has the interval of the standing resume');
});

test('without the coverage, or without the change, a refused manager is asked again at the next pass', async () => {
  for (const options of [{covered: false}, {changed: false}]) {
    const {refused} = await refusedSessions(options);
    assert.deepEqual([await refused(), await refused(), await refused()], ['manager', 'manager', 'manager'], JSON.stringify(options));
  }
});

test('work a lead assigned itself and that fails every time is assigned again after a growing interval only', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered, state: null});
    await stored(db, "update public.work_projects set phase='research',active_mission_id=null where id=$1", [ids.project]);
    const resting = (...changes) => trial(db, changes, () => scalar(db, 'select public.project_org_management_resting($1,$2,null) r', [ids.project, ids.root]));
    const work = async (status, minutes, worker = ids.reviewer) => {
      const mission = await scalar(db, 'select gen_random_uuid() id'), id = await scalar(db, 'select gen_random_uuid() id');
      await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at,updated_at)
        select $1,'Find the sources',jsonb_build_array(to_jsonb(a)),$2,60000,now()+interval '1 hour',$3,'organization_work','{}',now()-$4*interval '1 minute',now()-$4*interval '1 minute'
        from public.managed_agents a where a.id=$5`, [mission, status, ids.project, minutes, ids.agents.reviewer]);
      await stored(db, `insert into public.project_organization_work(id,project_id,node_id,decision_id,capability,instruction,mission_id,status)
        values($1,$2,$3,$4,'research','Find the sources',$5,$6)`, [id, ids.project, worker, ids.decisionJob, mission, status === 'completed' ? 'completed' : 'blocked']);
      return {id, mission};
    };
    await work('blocked', 4);
    assert.equal(await resting(), false, 'one failure is answered at once');
    await work('blocked', 3);
    assert.equal(await resting(), covered);
    assert.equal(await resting(["update public.agent_missions set updated_at=now()-interval '6 minutes' where project_id=$1", ids.project]), false, 'the interval is over');
    if (!covered) continue;
    // What waits for this lead otherwise is decided at once.
    await addWaiting(db, ids, resting);
    await work('completed', 2);
    assert.equal(await resting(), false, 'work that was completed ends the row of failures');
  }
});
// Each thing that waits for the root beside its failed work, tried on its own.
async function addWaiting(db, ids, resting) {
  assert.equal(await resting(["update public.project_work_packages set status='review' where id=$1", ids.package]), false, 'a package to judge');
  assert.equal(await resting([`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values($1,$2,$3,'objective','Fixture question')`,
    ids.project, ids.developer, ids.root]), false, 'an exception from elsewhere');
  assert.equal(await resting([`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values($1,$2,$3,'objective','Fixture question')`,
    ids.project, ids.reviewer, ids.root]), false, 'another question of the worker whose work failed');
  for (const detail of ['The source could not be read.', null]) assert.equal(await resting(
    [`insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,detail) select w.mission_id,'work','work',$2,'Find the sources','failed',$3
      from public.project_organization_work w where w.project_id=$1 and w.status='blocked' order by w.mission_id limit 1`, ids.project, ids.agents.reviewer, detail],
    [`insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) values($1,$2,$3,'routine',$4)`,
      ids.project, ids.reviewer, ids.root, detail ?? 'Worker failed; inspect saved evidence before bounded repair']), true, 'the exception that the failed work itself raised');
}

// Minutes pass for the project, its sessions included.
async function wait(db, ids, minutes) {
  await elapse(db, ids.project, minutes);
  await stored(db, "update public.agent_missions set updated_at=updated_at-$2*interval '1 minute' where project_id=$1", [ids.project, minutes]);
}

test('the corrections of the pause and of the resume change three functions, run twice and leave anything unexpected alone', async () => {
  assert.ok(corrections > migration, 'a later file');
  assert.match(corrected, /^begin;/m); assert.match(corrected, /^commit;\s*$/m);
  assert.doesNotMatch(corrected, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b/im);
  const {db} = await scenario({changed: 'uncorrected'});
  const definitions = () => scalar(db, `select jsonb_object_agg(proname,jsonb_build_array(md5(pg_get_functiondef(oid)),prosecdef,provolatile,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  await db.query(corrected);
  const first = await definitions();
  assert.deepEqual(Object.keys(first).filter(name => old[name]?.[0] !== first[name][0]).sort(),
    ['project_org_management_resting', 'project_org_schedule_hierarchy', 'project_standing_resume']);
  for (const name of Object.keys(old)) assert.deepEqual(first[name].slice(1), old[name].slice(1), name + ' keeps its privileges and settings');
  await db.query(corrected);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');
  const other = (await scenario({changed: 'uncorrected'})).db;
  const scheduler = await scalar(other, "select pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure) d");
  await other.query(scheduler.replace('is asked again after a growing interval, because', 'is asked again later, because'));
  await assert.rejects(other.query(corrected), /Unexpected predecessor of project_org_schedule_hierarchy/);
  await other.query('rollback');
});

test('a manager that rests never makes the project stop because another lead has nothing to change', async () => {
  // The final assessment asks the Director at every pass; the manager that has to commission its work is refused every time.
  for (const changed of ['uncorrected', true]) {
    const {db, ids} = await scenario({shape: 'hierarchy', state: 'queued', contracted: false, changed});
    await stored(db, "update public.agent_missions set deadline=now()+interval '9 hours' where id=$1", [ids.lifecycle.mission]);
    const asked = {manager: [], Director: []}, stops = [];
    for (let minute = 0; minute < 45; minute++) {
      if ((await project(db, ids.project)).status === 'blocked') { stops.push(minute); await resume(db, ids.project); }
      const pass = await tick(db), node = pass.schedule?.nodeId;
      if (node === ids.manager) { asked.manager.push(minute); await failSession(db); }
      if (node === ids.root) {
        asked.Director.push(minute);
        const open = (await db.query("select id from public.project_organization_exceptions where project_id=$1 and owner_id=$2 and status='open'", [ids.project, ids.root])).rows;
        await decide(db, open.length ? open.map(e => ({action: 'escalate', exceptionId: e.id})) : [{action: 'ready'}]);
      }
      await wait(db, ids, 1);
    }
    if (changed === true) {
      assert.deepEqual(stops, []);
      assert.ok(asked.manager.length >= 4 && asked.manager.at(-1) > 15, 'the manager is asked again and again: ' + asked.manager);
      const gaps = asked.manager.slice(1).map((minute, i) => minute - asked.manager[i]);
      assert.ok(gaps[0] <= 2 && gaps.slice(1).every(gap => gap >= 5) && gaps.at(-1) >= gaps[1], 'and less and less often: ' + asked.manager);
    } else assert.ok(stops.length > 0, 'the release before stopped the project meanwhile');
  }
});

test('a manager rests for the refusals the scheduler counted, and until its superior decides about it', async () => {
  const {db, ids} = await scenario({shape: 'hierarchy', state: 'queued', contracted: false});
  const scope = await scalar(db, 'select approved_hash from public.work_projects where id=$1', [ids.project]);
  // `count` refused sessions of the manager, the latest `minutes` ago, one every minute before.
  const refusals = (count, minutes, change = {}) => Array.from({length: count}, (_, i) => [
    `with s as (insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence,created_at,updated_at)
       select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),'blocked',60000,now()+interval '1 hour',$1,'management',
        jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$3::text),now()-$4*interval '1 minute',now()-$4*interval '1 minute' from public.managed_agents a where a.id=$5 returning id,created_at)
     insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,created_at,detail,result) select id,'decision','work',$5,'Decide','failed',created_at,$6,$7::jsonb from s`,
    ids.project, ids.manager, change.about ?? ids.lifecycle.mission, minutes + i, change.agent ?? ids.agents.manager, change.detail ?? 'Refused.', JSON.stringify(change.result ?? {detail: 'Refused.'})]);
  const rests = (...changes) => trial(db, changes, () => scalar(db, 'select public.project_org_management_resting($1,$2,$3) r', [ids.project, ids.manager, ids.lifecycle.mission]));
  assert.equal(await rests(...refusals(1, 1)), false, 'one refusal is answered at once');
  assert.equal(await rests(...refusals(2, 1)), true);
  assert.equal(await rests(...refusals(8, 1)), true);
  // In development only the sessions since the approval of the scope count, as in the scheduler.
  const development = [["update public.work_projects set phase='development',approval_hash=approved_hash where id=$1", ids.project],
    ["update public.agent_missions set project_kind='development' where id=$1", ids.lifecycle.mission],
    [`insert into public.project_events(project_id,event,data,created_at) values($1,'approve',jsonb_build_object('approval_hash',$2::text,'previous_status','awaiting_approval'),now()-interval '5 minutes')`, ids.project, scope]];
  assert.ok(scope, 'the fixture has an approved scope');
  assert.equal(await rests(...development, ...refusals(7, 6), ...refusals(1, 1)), false, 'seven refusals before the approval and one after it');
  assert.equal(await rests(...development, ...refusals(7, 6), ...refusals(2, 1)), true, 'two after it');
  // A session whose evidence could not be prepared has its own way back.
  const unprepared = refusals(2, 1, {detail: 'Management evidence could not be prepared within its input limit.', result: {detail: 'Management evidence could not be prepared.', managementContextPreparationFailed: true}});
  const failed = await trial(db, unprepared, () => scalar(db, `select bool_and(public.project_management_context_preparation_failed(id)) f from public.agent_missions where project_id=$1 and objective='Decide'`, [ids.project]));
  assert.equal(await rests(...unprepared), !failed, 'counted only when the scheduler counts it');
  // Another leader, and a decision of the superior about this manager.
  const [actor, leader] = [await scalar(db, 'select gen_random_uuid() id'), await scalar(db, 'select gen_random_uuid() id')];
  const replaced = [["insert into public.actors(id,name,system_prompt) values($1,'Fixture successor','Fixture agent.')", actor],
    ['insert into public.managed_agents(id,actor_id,config) select $1,$2,config from public.managed_agents where id=$3', leader, actor, ids.agents.manager],
    ['update public.project_organization_nodes set agent_id=$2 where id=$1', ids.manager, leader]];
  assert.equal(await rests(...refusals(4, 1), ...replaced), false, 'a new leader');
  assert.equal(await rests(...refusals(4, 3), ...replaced, ...refusals(2, 1, {agent: leader})), true, 'its own refusals count');
  const decision = commands => [`insert into public.project_organization_decisions(project_id,node_id,assignment_id,decision,created_at) values($1,$2,$3,$4::jsonb,now())`,
    ids.project, ids.root, ids.decisionJob, JSON.stringify(commands)];
  const free = ["delete from public.project_organization_decisions where assignment_id=$1", ids.decisionJob];
  assert.equal(await rests(...refusals(4, 1), free, decision([{action: 'amend_delegation', nodeId: ids.manager}])), false, 'its delegation was changed');
  assert.equal(await rests(...refusals(4, 1), free, decision([{action: 'amend_delegation', nodeId: ids.developer}])), true, 'the delegation of another node');
  assert.equal(await rests(...refusals(4, 1), free, decision([{action: 'escalate', exceptionId: ids.manager}])), true, 'the matter was only passed on');
});

test('a covered project that an earlier release stopped for a refused request gets the one recorded rerun of its job', async () => {
  const refusal = {detail: 'No eligible model request fits the remaining mission allowance.', admissionDenied: true, requestedTokens: 100193, remainingTokens: 6118};
  const stopped = async ({covered = true, changed = true, result = refusal} = {}) => {
    const {db, ids} = await scenario({covered, state: 'queued', changed});
    // The job was admitted, claimed and refused before any model answered; the project recorded the named stop at that state.
    await stored(db, `insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint)
      select $1,$2,public.project_smart_fingerprint(j) from public.mission_assignments j where j.id=$1`, [ids.lifecycle.review, ids.lifecycle.contract]);
    await stored(db, "update public.mission_assignments set status='failed',attempts=1,result=$2::jsonb,detail=$3 where id=$1", [ids.lifecycle.review, JSON.stringify(result), result.detail]);
    await stored(db, "update public.agent_missions set status='blocked',detail='An assignment exhausted recovery attempts.' where id=$1", [ids.lifecycle.mission]);
    const detail = 'The assessment worker failed before its result could be verified: ' + result.detail;
    await stored(db, "update public.work_projects set status='blocked',detail=$2,lease=null,lease_until=null where id=$1", [ids.project, detail]);
    await stored(db, `insert into public.project_events(project_id,event,data) values($1,'block',jsonb_build_object('detail',$2::text,
      'managementState',public.project_org_management_state($1,public.project_org_lifecycle_mission($1))))`, [ids.project, detail]);
    await elapse(db, ids.project, 120);
    return {db, ids};
  };
  const {db, ids} = await stopped();
  assert.equal(await scalar(db, 'select public.project_org_named_stop_kind(detail) k from public.work_projects where id=$1', [ids.project]), 'lifecycle_job_failed');
  const answer = await resume(db, ids.project);
  assert.equal(answer?.resumed, true, JSON.stringify(answer));
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, ids.root, JSON.stringify(asked));
  // The one rerun is used: the same refusal is no reason for a second one.
  await stored(db, `insert into public.project_events(project_id,event,data) values($1,'worker_resource_amended',jsonb_build_object('kind','lifecycle-rerun-v1','assignmentId',$2::text))`,
    [ids.project, ids.lifecycle.review]);
  assert.equal(await scalar(db, 'select public.project_org_lifecycle_rerun_eligible($1) e', [ids.lifecycle.review]), false);
  // As long as the job is not offered, because its manager's sessions failed twice for example, every further resume waits longer.
  const held = await stopped();
  const again = async minutes => { await elapse(held.db, held.ids.project, minutes); return (await resume(held.db, held.ids.project))?.resumed === true; };
  const stop = async () => {
    await stored(held.db, "update public.work_projects set status='blocked',detail=$2,updated_at=now() where id=$1", [held.ids.project, 'The assessment worker failed before its result could be verified: ' + refusal.detail]);
    await stored(held.db, `insert into public.project_events(project_id,event,data) values($1,'block',jsonb_build_object('managementState',public.project_org_management_state($1,public.project_org_lifecycle_mission($1))))`, [held.ids.project]);
  };
  assert.equal(await again(0), true); await stop();
  assert.deepEqual([await again(1), await again(8), await again(2)], [false, false, true], 'ten minutes after the second stop'); await stop();
  assert.deepEqual([await again(11), await again(8), await again(2)], [false, false, true], 'twenty minutes after the third'); await stop();
  for (const [what, options] of [['a project that is not covered', {covered: false}], ['the release before', {changed: false}],
    ['a refusal without its figures', {result: {detail: refusal.detail, admissionDenied: true}}]]) {
    const other = await stopped(options);
    assert.notEqual((await resume(other.db, other.ids.project))?.resumed, true, what);
    assert.equal((await project(other.db, other.ids.project)).status, 'blocked', what);
  }
});

test("a mission whose window ended is reopened by its saved contracts as they are, for every job that waits in it", async () => {
  // The application writes the latest deadline into every contract, so a lead that keeps its figures repeats the saved contract.
  const ended = async (changed = true) => {
    const {db, ids} = await scenario({state: 'expired_window', changed});
    await stored(db, `update public.project_worker_contracts set deadline=now()+interval '5 hours',contract=jsonb_set(contract,'{deadline}',to_jsonb(now()+interval '5 hours')) where id=$1`, [ids.lifecycle.contract]);
    // A second job of the same mission, ready as well.
    const [job, saved] = [await scalar(db, 'select gen_random_uuid() id'), await scalar(db, 'select gen_random_uuid() id')];
    await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,created_at)
      select $1,mission_id,'second_review',role,agent_id,instruction,dependencies,status,attempts,created_at from public.mission_assignments where id=$2`, [job, ids.lifecycle.review]);
    await stored(db, 'insert into public.project_organization_assignments(assignment_id,node_id,contract_hash) select $1,node_id,contract_hash from public.project_organization_assignments where assignment_id=$2', [job, ids.lifecycle.review]);
    await stored(db, `insert into public.project_worker_contracts(id,project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
      select $1,project_id,manager_id,worker_id,decision_assignment,$2,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments from public.project_worker_contracts where id=$3`, [saved, job, ids.lifecycle.contract]);
    const same = async (assignmentId, contractId) => { const {contract} = await one(db, 'select contract from public.project_worker_contracts where id=$1', [contractId]);
      return {action: 'authorize_assignment', assignmentId, expectedContractHash: await contractHash(db, contract), smart: contract}; };
    const asked = await tick(db);
    assert.equal(asked.schedule?.nodeId, ids.root, JSON.stringify(asked));
    return {db, ids, commands: [await same(ids.lifecycle.review, ids.lifecycle.contract), await same(job, saved)]};
  };
  const {db, ids, commands} = await ended();
  await decide(db, commands);
  const m = await one(db, 'select status,deadline>now() as open from public.agent_missions where id=$1', [ids.lifecycle.mission]);
  assert.deepEqual(m, {status: 'running', open: true});
  assert.equal((await events(db, ids.project, 'mission_window_reopened')).length, 1, 'the first of them reopens it');
  assert.equal((await tick(db)).action, 'lifecycle');
  assert.equal((await claimAssignment(db)).mission.id, ids.lifecycle.mission);

  // In a mission that runs, a correction that changes nothing is no correction: it is refused as before.
  const before = await ended(false);
  await assert.rejects(decide(before.db, before.commands), /Resource amendment requires unchanged unexecuted assignment and exact prior contract/, 'the release before');
  const running = await ended();
  await stored(running.db, "update public.agent_missions set status='running',detail=null,deadline=now()+interval '1 hour' where id=$1", [running.ids.lifecycle.mission]);
  await assert.rejects(decide(running.db, running.commands), /Resource amendment requires unchanged unexecuted assignment and exact prior contract/);
});

test('the package that carries the work admits and settles any usage of a covered project', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered});
    const running = ["update public.project_work_packages set status='running' where id=$1", ids.package];
    const admit = (tokens, cost, ...changes) => trial(db, [running, ...changes], async () => {
      await db.query('select public.project_package_admission($1,$2,$3)', [ids.developmentMission, tokens, cost]); return 'admitted'; });
    const REFUSED = 'Work package authority exhausted or changed';
    assert.equal(await admit(1000, 1000), 'admitted');
    assert.equal(await admit(2000001, 0), covered ? 'admitted' : REFUSED, 'tokens');
    assert.equal(await admit(0, 40000001), covered ? 'admitted' : REFUSED, 'exposure');
    assert.equal(await admit(0, 0, ["update public.project_work_packages set status='review' where id=$1", ids.package]), REFUSED, 'a package that does not run');
    assert.equal(await admit(0, 0, ["update public.project_work_packages set deadline=now()-interval '1 minute' where id=$1", ids.package]), REFUSED, 'a package past its deadline');
    assert.equal(await admit(0, 0, ["update public.project_organization_nodes set status='blocked' where id=$1", ids.reviewer]), REFUSED, 'a reviewer that is not active');

    await stored(db, ...[running[0], [ids.package]]);
    await stored(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,organization_exposure_microusd,organization_unit_microusd)
      values(gen_random_uuid(),$1,gen_random_uuid(),$2,1000,15000,15)`, [ids.developmentJob, MODEL]);
    await db.query("update public.mission_calls set status='completed',actual_tokens=2500000 where job_id=$1", [ids.developmentJob]);
    assert.equal(Number(await scalar(db, "select public.project_package_usage($1)->>'tokens' t", [ids.package])), 2500000);
    assert.equal((await pkg(db, ids.package)).status, covered ? 'running' : 'review');
    assert.equal((await node(db, ids.manager)).decision_needed, !covered);
    assert.equal(await scalar(db, 'select count(*)::int n from public.project_organization_exceptions where project_id=$1', [ids.project]), covered ? 0 : 1);
  }
});

test("a coding run's own calls are recorded and refused by no figure of a covered project", async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered});
    // The figures of the run's own delivery plan are the subject of the tests of the coding account below.
    await db.query('alter table public.benchmark_budget_calls disable trigger developer_dollar_admission');
    await stored(db, "insert into public.project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,array['app/demo/'])", [ids.developer, ids.scope]);
    await stored(db, `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_task_id,developer_project_id)
      values($1,'developer',$2,1000000000,$3,$4)`, [ids.package, ids.actor, ids.developmentJob, ids.project]);
    const call = tokens => db.query(`insert into public.benchmark_budget_calls(id,account_id,request_key,model,reserved_tokens)
      values($1,$2,'fixture-request','fixture-model',$3)`, [ids.scopeCall, ids.package, tokens]);
    const exposure = amount => db.query(`insert into public.benchmark_dollar_exposures(call_id,account_id,reserved_microusd,exposure_microusd,price_per_million,basis,price_evidence)
      values($1,$2,$3::numeric,$3::numeric,15,'reserved','{}')`, [ids.scopeCall, ids.package, amount]);
    ids.scopeCall = ids.chat;
    const outcome = (act, ...changes) => trial(db, changes, async () => { await act(); return 'recorded'; });
    assert.equal(await outcome(() => call(100000)), 'recorded');
    assert.equal(await outcome(() => call(500000)), covered ? 'recorded' : 'SMART cumulative token authority exhausted', 'the contract');
    assert.equal(await outcome(() => call(1500000)), covered ? 'recorded' : 'Native delegated resource authority exhausted', 'the worker');
    assert.equal(await outcome(() => call(1000), ["update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", ids.manager]),
      'Native delegated resource authority exhausted', 'a lead past its deadline');
    await call(100000);
    assert.equal(await outcome(() => exposure(5000000)), 'recorded');
    assert.equal(await outcome(() => exposure(5000001)), covered ? 'recorded' : 'Native project monetary ceiling exceeded', 'the exposure of one call');
    assert.equal(await outcome(() => exposure(1000), ['update public.project_organization_authority set per_call_microusd=1,ceiling_microusd=1 where project_id=$1', ids.project]),
      covered ? 'recorded' : 'Native project monetary ceiling exceeded', 'the exposure of the project');
    await exposure(5000000);
    await db.query('update public.benchmark_dollar_exposures set exposure_microusd=60000000 where call_id=$1', [ids.scopeCall]);
    assert.equal((await project(db, ids.project)).status, covered ? 'running' : 'blocked', 'the settlement of the run');
  }
});

// The contract of one bounded work, as a lead states it.
const smart = (ids, over = {}) => ({objective: 'Compare the approved rules with the game', deliverable: 'One comparison',
  instruction: 'Compare every approved rule with the delivered game.', parentObjective: ids.managerObjective, capability: 'analysis',
  acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}], inventory: [{item: 'The approved rules', contextChars: 1000}],
  estimate: {basis: 'declared_inventory', rationale: 'One bounded comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 900},
  paths: [], tokens: 20000, maxAssignments: 1, deadline: later(2), ...over});
// The next management session, opened by the scheduler for the lead of the workers; `act` decides in it and is taken back.
async function session(db, ids) {
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  const asked = await tick(db);
  assert.equal(asked.schedule?.nodeId, ids.manager, JSON.stringify(asked));
  return claimAssignment(db);
}
const deciding = (db, claim, commands, changes = [], read = async () => 'accepted') => trial(db, changes, async () => {
  await db.query('select public.project_org_decide($1,$2,$3)', [claim.job.id, claim.job.lease, JSON.stringify(commands)]);
  return read();
});
const CONTRACT = 'SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';

test("a lead's figures for its work and its workers bound nothing in a covered project", async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({shape: 'managed', covered});
    const claim = await session(db, ids);
    const assign = over => deciding(db, claim, [{action: 'assign', nodeId: ids.reviewer, capability: 'analysis', smart: smart(ids, over)}]);
    assert.equal(await assign({}), 'accepted');
    assert.equal(await assign({tokens: 1500000}), covered ? 'accepted' : CONTRACT, "more than the worker's share");
    // What one request can hold is no figure of usage: it is the same for every project.
    assert.equal(await assign({inventory: [{item: 'The approved rules', contextChars: 40000}]}), 'accepted', "one request holds more than the agent's own limit");
    assert.equal(await assign({inventory: [{item: 'The approved rules', contextChars: 48000}]}), CONTRACT, 'more than one request holds');
    assert.equal(await assign({maxAssignments: 2}), CONTRACT, 'an estimate that its own contract cannot hold');
    assert.equal(await assign({deadline: later(24)}), CONTRACT, 'a window past the project');

    const appoint = tokens => deciding(db, claim, [{action: 'appoint', kind: 'worker', area: 'independent_qa', name: 'Second Reviewer', objective: 'Review the rules again',
      acceptance: ['The second review is independent'], tools: ['analysis'], paths: [], tokens, deadline: later(5)}],
    [], () => scalar(db, "select token_limit::text t from public.project_organization_nodes where name='Second Reviewer'"));
    assert.equal(await appoint(1000000), '1000000');
    assert.equal(await appoint(7000000), covered ? '7000000' : 'Child resources exceed parent', "more than the lead's share");
  }
});

test('lifecycle work declares what one request of its stage holds, in every project', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered, state: 'queued', contracted: false});
    await tick(db);
    const claim = await claimAssignment(db);
    assert.equal(claim.mission.project_kind, 'management');
    const review = await one(db, 'select * from public.mission_assignments where id=$1', [ids.lifecycle.review]);
    const authorize = (contextChars, changes = []) => deciding(db, claim, [{action: 'authorize_assignment', assignmentId: review.id,
      smart: smart(ids, {instruction: review.instruction, inventory: [{item: 'The candidate and its sources', contextChars}]})}], changes);
    const game = [["update public.agent_missions set project_evidence=project_evidence||'{\"gameContract\":{\"rules\":[]}}'::jsonb where id=$1", ids.lifecycle.mission]];
    assert.equal(await authorize(40000), 'accepted');
    assert.equal(await authorize(60000), CONTRACT, 'an ordinary review');
    assert.equal(await authorize(60000, game), 'accepted', "a game's independent review");
    assert.equal(await authorize(96000, game), CONTRACT);
  }
});
test('a corrected contract may exceed the share of its worker in a covered project', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered, state: 'queued', contracted: false});
    await tick(db);
    const claim = await claimAssignment(db), {review} = ids.lifecycle;
    const saved = smart(ids, {instruction: await scalar(db, 'select instruction from public.mission_assignments where id=$1', [review]), deadline: later(1)});
    await stored(db, `insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,parent_hash,token_limit,max_assignments,deadline,agent_version)
      select $1,$2,$3,$6,$4,'review',$5::jsonb,p.approved_hash,encode(sha256(convert_to($5::jsonb->>'parentObjective','UTF8')),'hex'),20000,1,($5::jsonb->>'deadline')::timestamptz,a.version
      from public.managed_agents a join public.project_organization_nodes n on n.agent_id=a.id join public.work_projects p on p.id=n.project_id where n.id=$3`,
    [ids.project, ids.manager, ids.reviewer, review, JSON.stringify(saved), claim.job.id]);
    const expectedContractHash = await contractHash(db, saved);
    const correct = (tokens, over = {}) => deciding(db, claim, [{action: 'authorize_assignment', assignmentId: review, expectedContractHash,
      smart: {...saved, tokens, estimate: {...saved.estimate, tokens}, ...over}}], [],
    () => scalar(db, 'select token_limit::text t from public.project_worker_contracts where target_assignment=$1', [review]));
    const refused = 'Resource amendment exceeds existing authority or has execution evidence';
    assert.equal(await correct(30000), '30000');
    assert.equal(await correct(1500000), covered ? '1500000' : refused, "more than the worker's share");
    // The rest of a correction is as exact as before: never less, never past the project, nothing else changed.
    assert.equal(await correct(19000), refused);
    assert.equal(await correct(30000, {deadline: later(24)}), refused);
    assert.equal(await correct(30000, {instruction: 'Another one.'}), 'Resource amendment requires unchanged unexecuted assignment and exact prior contract');
  }
});
test('the size rule of the database is the size rule of the request', async () => {
  const {db, ids} = await scenario({state: 'queued'});
  const {lifecycleContextLimit, missionInputLimit} = modules()('@/lib/missions/request-budget');
  const kinds = ['research', 'specification', 'assessment', 'development', 'management', 'organization_work'];
  const evidences = [{}, {projectProfile: 'game'}, {gameContract: {rules: []}}, {gameRules: {}}, {projectProfile: 'game', gameContract: {}}, {gameContract: 'text'}];
  for (const kind of kinds) for (const evidence of evidences) for (const role of ['plan', 'work', 'compose', 'review', 'revise']) {
    const given = await trial(db, [['update public.agent_missions set project_kind=$2,project_evidence=$3 where id=$1', ids.lifecycle.mission, kind, JSON.stringify(evidence)],
      ['update public.mission_assignments set role=$2 where id=$1', ids.lifecycle.review, role]],
    () => scalar(db, 'select public.project_lifecycle_context_limit($1) l', [ids.lifecycle.review]));
    const mission = {project_id: ids.project, project_kind: kind, project_evidence: evidence};
    assert.equal(given, lifecycleContextLimit(role, mission), JSON.stringify([kind, role, evidence]));
    assert.ok(given <= missionInputLimit({mission, job: {role}}), 'never more than the request holds: ' + JSON.stringify([kind, role, evidence]));
  }
});

test('a small share neither closes the sessions of a covered lead nor shrinks its missions', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({shape: 'managed', covered});
    const flag = ['update public.project_organization_nodes set decision_needed=true where id=$1', ids.manager];
    const share = tokens => ['update public.project_organization_nodes set token_limit=$2 where id=$1', ids.manager, tokens];
    const opened = tokens => trial(db, [flag, share(tokens)], async () => {
      const {schedule} = await tick(db);
      return schedule.blocked ?? scalar(db, "select token_allowance from public.agent_missions where project_id=$1 and project_kind='management' and status<>'completed'", [ids.project]);
    });
    assert.equal(await opened(6000000), 60000);
    assert.equal(await opened(20000), covered ? 60000 : 20000);
    const small = await opened(9000);
    assert.equal(small, covered ? 60000 : small);
    if (!covered) assert.equal(typeof small, 'string', 'the release stops the project: ' + small);
  }
});

test('a coding mission of a covered project starts with a whole mission allowance, whatever its package has used', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered});
    const start = used => trial(db, [
      ["update public.work_projects set phase='development',milestone_index=0,preview=null,lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1", ids.project],
      ["update public.project_work_packages set status='queued' where id=$1", ids.package],
      ["insert into public.project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,array['app/demo/'])", ids.developer, ids.scope],
      [`insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens,organization_exposure_microusd,organization_unit_microusd)
        values(gen_random_uuid(),$1,gen_random_uuid(),$2,'completed',$3,$3,1,15)`, ids.developmentJob, MODEL, used],
    ], async () => {
      const lease = await scalar(db, 'select lease from public.work_projects where id=$1', [ids.project]);
      assert.equal(await scalar(db, "select public.finish_work_project($1,$2,'child',$3) r", [ids.project, lease,
        {kind: 'development', objective: 'Implement the approved game.', evidence: {approvedScopeHash: ids.scope}}]), true);
      return scalar(db, "select m.token_allowance from public.work_projects p join public.agent_missions m on m.id=p.active_mission_id where p.id=$1", [ids.project]);
    });
    assert.equal(await start(1000), 120000);
    assert.equal(await start(1960000), covered ? 120000 : 40000);
    const nothing = await start(1995000);
    if (covered) assert.equal(nothing, 120000); else assert.match(nothing, /token_allowance_check/, 'the release cannot start the repair');
  }
});

// The usage a package's implementation has recorded, whoever made the calls.
const USED = (ids, tokens) => [`insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens,organization_exposure_microusd,organization_unit_microusd)
  values(gen_random_uuid(),$1,gen_random_uuid(),$2,'completed',$3,$3,1,15)`, ids.developmentJob, MODEL, tokens];
const GRANT = (ids, node) => ["insert into public.project_organization_scope_grants(node_id,scope_hash,paths) values($1,$2,array['app/demo/'])", node, ids.scope];
const PACKAGE = (ids, status) => ['update public.project_work_packages set status=$2,findings=$3 where id=$1', ids.package, status, status === 'rejected' ? '["The board is clipped"]' : null];

test('a covered package is commissioned, accepted and repaired whatever it was given and has used', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({shape: 'managed', covered});
    const claim = await session(db, ids);
    const acceptance = (await pkg(db, ids.package)).contract.acceptance;
    const accept = tokens => deciding(db, claim, [{action: 'evaluate_package', packageId: ids.package, assignmentId: ids.developmentJob, accepted: true,
      checks: passedChecks(acceptance, ids.developmentJob)}], [PACKAGE(ids, 'review'), USED(ids, tokens)]);
    assert.equal(await accept(300000), 'accepted');
    assert.equal(await accept(2100000), covered ? 'accepted' : 'Verified original package acceptance required');

    const repair = (tokens, ...changes) => deciding(db, claim, [{action: 'repair_package', packageId: ids.package}], [PACKAGE(ids, 'rejected'), USED(ids, tokens), ...changes]);
    const available = (tokens, ...changes) => trial(db, [PACKAGE(ids, 'rejected'), USED(ids, tokens), ...changes], async () => {
      const answer = await scalar(db, 'select public.project_org_package_repair_availability($1) a', [ids.package]); return answer.available ? 'available' : answer.limit; });
    assert.equal(await available(200000), 'available'); assert.equal(await repair(200000), 'accepted');
    const share = 'the development contract has no token authority for one more assignment';
    assert.equal(await available(300000), covered ? 'available' : share);
    assert.equal(await repair(300000), covered ? 'accepted' : 'Bounded package repair unavailable: ' + share);
    assert.equal(await available(2100000), covered ? 'available' : 'the package usage limit is reached');
    assert.equal(await repair(2100000), covered ? 'accepted' : 'Bounded package repair unavailable');
    const attempts = ['update public.project_work_packages set max_attempts=1 where id=$1', ids.package];
    assert.equal(await available(1000, attempts), 'the package attempt limit is reached');
    assert.equal(await repair(1000, attempts), 'Bounded package repair unavailable', 'attempts are no figure of usage');

    const task = (role, over) => smart(ids, {objective: `Package ${role} of the game`, instruction: `Do the package ${role}.`, capability: role === 'development' ? 'development' : 'analysis',
      paths: role === 'development' ? ['app/demo/page.tsx'] : [], ...over});
    const commission = (tokens, ceilingMicrousd = 40000000) => deciding(db, claim, [{action: 'commission_package', milestoneIndex: 0, workerId: ids.developer,
      writerId: ids.developer, reviewerId: ids.reviewer, objective: 'Implement the approved game', deliverables: ['The game'], interfaces: [], acceptance,
      paths: ['app/demo/'], dependencies: [], tokens, ceilingMicrousd, deadline: later(5), maxAttempts: 3,
      tasks: {development: task('development', {tokens: 200000}), compose: task('compose'), review: task('review')}}],
    [['update public.project_work_packages set milestone_index=7 where id=$1', ids.package], GRANT(ids, ids.manager), GRANT(ids, ids.developer),
      ["update public.work_projects set phase='development',milestone_index=0 where id=$1", ids.project]]);
    assert.equal(await commission(900000), 'accepted');
    assert.equal(await commission(1500000), covered ? 'accepted' : 'Package resources exceed delegated authority', "more than the lead's share");
    assert.equal(await commission(900000, 60000000), covered ? 'accepted' : 'Package resources exceed delegated authority');
    assert.equal(await commission(100000), covered ? 'accepted' : 'SMART contract exceeds package authority', 'less than its own contracts');
    assert.equal(await commission(60000), 'Package resources exceed delegated authority', 'no package at all');
  }
});

test("every attempt of a package has first limits, whatever a delivery plan made of its contracts", async () => {
  for (const covered of [true, false]) for (const changed of [true, false]) {
    const {db, ids} = await scenario({covered, changed});
    const POOL = 800000;
    // An attempt that waits for its first authority: nothing was called yet.
    const waiting = [["update public.work_projects set phase='development',milestone_index=0,token_allowance=20000000,active_mission_id=$2 where id=$1", ids.project, ids.developmentMission],
      ["update public.agent_missions set status='running',deadline=now()+interval '2 hours' where id=$1", ids.developmentMission],
      ["update public.mission_assignments set instruction='Do the package development.',status='running' where id=$1", ids.developmentJob],
      [PACKAGE(ids, 'running')[0], ids.package, 'running', null],
      ['update public.project_organization_nodes set token_limit=4000000 where id=any($1::uuid[])', [ids.developer, ids.reviewer]],
      [`insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,package_id,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments)
        select project_id,manager_id,$2,decision_assignment,package_id,'compose',contract||'{"capability":"compose"}',scope_hash,parent_hash,agent_version,token_limit,deadline,1
        from public.project_worker_contracts where package_id=$1 and role='review'`, ids.package, ids.developer]];
    const limits = (share, pool) => trial(db, [...waiting, ["update public.project_worker_contracts set token_limit=$2 where package_id=$1 and role<>'development'", ids.package, pool],
      ['update public.project_work_packages set token_limit=$2 where id=$1', ids.package, share]],
    () => scalar(db, 'select public.project_org_initial_native_package_limits($1) l', [ids.developmentJob]));
    const expected = (development, completion) => ({developmentTokens: development, completionTokens: completion, assessmentTokens: 60000, cumulativeTokens: development + 60000});
    assert.deepEqual(await limits(2000000, 80000), expected(360000 + 160000, 160000), 'the contracts as the lead wrote them');
    // A plan's terms: each of the two contracts holds the whole pool, the package holds it once.
    const terms = await limits(360000 + POOL, POOL);
    if (changed) assert.deepEqual(terms, expected(360000 + POOL, POOL)); else assert.equal(terms, null, 'the release prepares no further attempt');
    const small = await limits(400000, 20000);
    if (changed && covered) assert.deepEqual(small, expected(360000 + 60000, 60000)); else assert.equal(small, null, 'less than its development and the least completion');
    // Guesses that add up to more than the whole project has: the limits are what it has left.
    const left = 20000000 - 60000 - Number(await scalar(db, 'select coalesce(sum(greatest(actual_tokens,reserved_tokens)),0) u from public.agent_missions where project_id=$1', [ids.project]));
    const guessed = await limits(999999999, 999999999);
    if (changed && covered) assert.deepEqual(guessed, expected(left, Math.floor(left / 2))); else assert.equal(guessed, null, 'more than the project has');
  }
});

// The records of a game's specification that waits for its independent review.
async function drafting({covered = true} = {}) {
  const {db, ids} = await scenario({covered, state: 'queued', contracted: false});
  const text = 'The drafted specification.';
  await stored(db, "update public.work_projects set phase='specification',approved_hash=null where id=$1", [ids.project]);
  await stored(db, `update public.agent_missions set project_kind='specification',project_evidence='{"projectProfile":"game","specificationBudget":{"version":1}}' where id=$1`, [ids.lifecycle.mission]);
  await stored(db, `update public.mission_assignments set result=jsonb_build_object('text',$2::text,'specificationNormalization',jsonb_build_object(
    'operation','canonical-validation-and-contract-expansion','expandedHash',encode(sha256(convert_to($2,'UTF8')),'hex'),'independentReviewRequired',true)) where id=$1`, [ids.lifecycle.compose, text]);
  await stored(db, `insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint) select $1,c.id,public.project_smart_fingerprint(j)
    from public.project_worker_contracts c,public.mission_assignments j where c.package_id=$2 and c.role='development' and j.id=$1`, [ids.lifecycle.compose, ids.package]);
  return {db, ids};
}
test('a specification review may have more than its stage without moving a share of another worker', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await drafting({covered});
    await tick(db);
    const claim = await claimAssignment(db);
    const plan = (tokens, ...changes) => trial(db, changes, () => scalar(db, 'select public.project_org_review_token_plan($1,$2,$3,$4) p', [claim.job.id, claim.job.lease, ids.reviewer, tokens]));
    const full = ['update public.project_organization_nodes set token_limit=30000 where id=$1', ids.reviewer];
    if (covered) {
      assert.deepEqual(await plan(20000), {commands: [], availableTokens: 24000, metered: true});
      assert.deepEqual(await plan(50000), {commands: [], availableTokens: 50000, metered: true});
      assert.deepEqual(await plan(50000, full), {commands: [], availableTokens: 50000, metered: true});
    } else {
      assert.deepEqual(await plan(20000), {commands: [], availableTokens: 24000});
      assert.equal(await plan(50000), null);
      const moved = await plan(20000, full);
      assert.ok(moved.commands.length && moved.commands.every(c => c.action === 'amend_delegation'), JSON.stringify(moved));
    }
    assert.equal(await plan(20000, ["update public.project_organization_nodes set status='blocked' where id=$1", ids.reviewer]), null, 'a reviewer that is not active');
  }
});

test('a stage of a specification has the room of one call in a covered project, and its share in another', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await drafting({covered});
    // The review is commissioned and claimed; what its mission used so far is the draft.
    const claim = {job: {id: ids.lifecycle.review, lease: '00000000-0000-4000-8000-000000000001'}};
    const room = (...changes) => trial(db, [["update public.mission_assignments set status='running',lease=$2,lease_until=now()+interval '5 minutes' where id=$1", claim.job.id, claim.job.lease],
      [`insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint) select j.id,c.id,public.project_smart_fingerprint(j)
        from public.project_worker_contracts c,public.mission_assignments j where c.package_id=$2 and c.role='review' and j.id=$1`, claim.job.id, ids.package], ...changes],
      () => scalar(db, 'select public.specification_call_capacity($1,$2) c', [claim.job.id, claim.job.lease]));
    const given = await room(), spent = await room([`insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens)
      values(gen_random_uuid(),$1,$2,$3,'completed',20000,20000)`, claim.job.id, claim.job.lease, MODEL]);
    assert.equal(given.authorized, true, JSON.stringify(given));
    if (covered) {
      assert.equal(given.metered, true);
      for (const value of [given, spent]) assert.equal(value.stageRemainingTokens, given.stageRemainingTokens, 'what it used is recorded and takes nothing away');
      assert.ok(given.stageRemainingTokens > 24000, JSON.stringify(given));
    } else {
      assert.equal('metered' in given, false);
      assert.deepEqual([given.stageRemainingTokens, spent.stageRemainingTokens], [24000, 4000]);
    }
  }
});

test("a covered project's approved coding task is dispatched and recovered whatever its mission has used", async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered});
    const coding = (mission, project, job) => [
      ["update public.work_projects set phase='development',milestone_index=0,status=$3,active_mission_id=$2 where id=$1", ids.project, ids.developmentMission, project],
      ["update public.agent_missions set status=$2,deadline=now()+interval '2 hours' where id=$1", ids.developmentMission, mission],
      [`update public.mission_assignments set status=$2,payload=payload||'{"approved":true}',result=null,detail='fetch failed',lease=case when $2='running' then gen_random_uuid() end,
        lease_until=case when $2='running' then now()+interval '5 minutes' end where id=$1`, ids.developmentJob, job],
      ["update public.agent_tasks set status='dispatching',external='{}' where id=$1", ids.developmentJob]];
    const full = ['update public.agent_missions set calls=max_calls,actual_tokens=token_allowance where id=$1', ids.developmentMission];
    const all = ['update public.agent_missions set token_allowance=120000,actual_tokens=600000 where id=$1', ids.developmentMission];
    const dispatch = (...changes) => trial(db, [...coding('running', 'running', 'running'), ...changes], async () => scalar(db, 'select public.claim_project_dispatch($1,$2,$3) r',
      [ids.developmentJob, await scalar(db, 'select lease from public.mission_assignments where id=$1', [ids.developmentJob]), ids.scope]));
    const recovered = (...changes) => trial(db, [...coding('blocked', 'blocked', 'failed'), ...changes], async () => {
      const resumed = await scalar(db, 'select public.recover_project_development_dispatch($1) r', [ids.developmentJob]), p = await project(db, ids.project);
      return resumed ? p.status : p.detail; });
    assert.equal(await dispatch(), true); assert.equal(await recovered(), 'running');
    for (const usage of [full, all]) {
      assert.equal(await dispatch(usage), covered);
      const after = await recovered(usage);
      if (covered) assert.equal(after, 'running'); else assert.match(after, /^Insufficient authorized coordination capacity/);
    }
    assert.equal(await dispatch(["update public.agent_missions set deadline=now()-interval '1 minute' where id=$1", ids.developmentMission]), false, 'a mission past its deadline');
  }
});

test('the ways back of a stopped mission are open to a covered project that has used its share', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await drafting({covered});
    const {mission, compose, review} = ids.lifecycle;
    const stop = [["update public.work_projects set status='blocked',profile='game' where id=$1", ids.project], ["update public.agent_missions set status='blocked' where id=$1", mission]];
    const full = ['update public.agent_missions set calls=max_calls,actual_tokens=token_allowance where id=$1', mission];
    const failed = (job, detail) => ["update public.mission_assignments set status='failed',attempts=1,detail=$2,result=jsonb_build_object('detail',$2::text) where id=$1", job, detail];
    const outcome = (changes, call, args = [ids.project]) => trial(db, [...stop, ...changes], async () => {
      const answer = await scalar(db, `select public.${call} r`, args);
      return Boolean(answer) && (await project(db, ids.project)).status === 'running'; });
    const owner = [ids.project, ids.actor, ids.chat];
    for (const [what, changes, call, args] of [
      ['a review whose evidence was too large', [failed(review, 'Mission evidence exceeds bounded context. Narrow the objective or deliverable.')], 'recover_bounded_game_review($1)'],
      ['a specification that was cut off', [failed(compose, 'Model output incomplete: incomplete')], 'retry_game_specification($1,$2,$3)', owner],
      ['an independent review that named wrong sources', [failed(review, 'Invalid task conflict provenance')], 'retry_project_review($1,$2,$3)', owner],
    ]) {
      assert.equal(await outcome(changes, call, args), true, what);
      assert.equal(await outcome([...changes, full], call, args), covered, what + ', with a used-up mission');
    }
  }
});

test("a covered project continues after its provider's outage although its mission has used its share", async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered, state: 'failed'});
    const {mission, review, contract: id} = ids.lifecycle;
    await stored(db, "update public.work_projects set phase='research',status='blocked',approved_hash=null,lease=null,lease_until=null where id=$1", [ids.project]);
    await stored(db, "update public.agent_missions set project_kind='research',status='blocked' where id=$1", [mission]);
    await stored(db, 'update public.project_worker_contracts set scope_hash=null where id=$1', [id]);
    await stored(db, `update public.mission_assignments set updated_at=now()-interval '20 minutes',result=jsonb_build_object('providerFailure',true,'attemptedModels',jsonb_build_array($2::text),
      'diagnostic',jsonb_build_object('providerAvailability',jsonb_build_array(jsonb_build_object('provider','openai','kind','cooldown')))) where id=$1`, [review, MODEL]);
    await stored(db, `insert into public.provider_health(provider_name,status,reason,failure_count,blocked_until,updated_at)
      values('openai','blocked','the provider timed out',1,now()-interval '5 minutes',now()-interval '25 minutes')`);
    await stored(db, `insert into public.project_events(project_id,event,created_at,data) select p.id,'organization_financial_authority',a.created_at,jsonb_build_object('owner',a.owner_id,
      'objectiveHash',a.objective_hash,'ceilingMicrousd',a.ceiling_microusd,'perCallMicrousd',a.per_call_microusd,'autonomousExecution',true,'terms',jsonb_build_object(
      'objective',p.objective,'clarifications',p.clarifications,'repositoryId',p.repository_id,'repository',p.repository_full_name,'deadline',p.deadline,
      'limits',jsonb_build_object('codingJobs',p.max_cycles,'missions',p.max_missions,'modelTokens',p.token_allowance)))
      from public.work_projects p join public.project_organization_authority a on a.project_id=p.id where p.id=$1`, [ids.project]);
    const back = (...changes) => trial(db, changes, async () => {
      assert.equal(typeof await scalar(db, 'select public.recover_mission_credit_failure($1) r', [ids.project]), 'boolean');
      return (await project(db, ids.project)).status; });
    assert.equal(await back(), 'running');
    assert.equal(await back(['update public.agent_missions set calls=max_calls,actual_tokens=token_allowance where id=$1', mission]), covered ? 'running' : 'blocked');
    assert.equal(await back(["update public.provider_health set blocked_until=now()+interval '1 hour'"]), 'blocked', 'while the provider is still unavailable');
  }
});

// The coding task's account as its last run left it: the approval with the figures of its delivery plan, one settled call
// of the run, and the assessment of the project booked on it. `limits` changes the plan.
const PLAN = {assessmentCalls: 12, assessmentTokens: 480000, completionTokens: 60000, developmentCalls: 40, developmentTokens: 2000000,
  perCallMicrousd: 40000000, ceilingMicrousd: 400000000};
async function accounted(covered) {
  const {db, ids, claim} = await reviewing(covered);
  const id = () => scalar(db, 'select gen_random_uuid() id');
  Object.assign(ids, {account: await id(), approval: await id(), grant: await id(), ran: await id()});
  await stored(db, "update public.work_projects set completion_contract='{\"assessment\":\"required\"}' where id=$1", [ids.project]);
  await stored(db, `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,spent_tokens,developer_task_id,developer_project_id)
    values($1,'developer',$2,3000000,1000,$3,$4)`, [ids.account, ids.actor, ids.developmentJob, ids.project]);
  await stored(db, `insert into public.benchmark_mission_bindings(mission_id,account_id,baseline_sha,developer_project_id)
    select m,$2,repeat('b',40),$3 from unnest(array[$1,$4]::uuid[]) m`, [ids.lifecycle.mission, ids.account, ids.project, ids.developmentMission]);
  await stored(db, `insert into public.benchmark_native_spending_approvals(id,owner_id,actor_id,chat_id,account_id,repository,model,protocol_digest,max_tokens,deadline,
     consumed_at,project_id,mission_assignment_id,task_id,developer_authority)
    select $1,$2,$3,$4,$5,'example/demo-game','fixture-model',repeat('a',64),3000000,now()+interval '1 day',now(),p.id,$6,$6,
     jsonb_build_object('version','ordinary-developer-v1','scopeHash',p.approved_hash,'completionContract',p.completion_contract,'limits',$7::jsonb,
      'binding',(select r.binding from public.project_runs r where r.mission_id=$8)) from public.work_projects p where p.id=$9`,
  [ids.approval, ids.owner, ids.actor, ids.chat, ids.account, ids.developmentJob, JSON.stringify(PLAN), ids.developmentMission, ids.project]);
  await stored(db, `insert into public.benchmark_execution_grants(id,token_digest,account_id,owner_actor_id,protocol_digest,repository,model,execution_epoch,deadline,
     stopped_at,project_id,mission_assignment_id,developer_approval_id)
    values($1,repeat('d',64),$2,$3,repeat('a',64),'example/demo-game','fixture-model',1,now()+interval '1 day',now(),$4,$5,$6)`,
  [ids.grant, ids.account, ids.actor, ids.project, ids.developmentJob, ids.approval]);
  await booked(db, ids, {id: ids.ran, job: ids.developmentJob, lease: ids.grant, model: 'fixture-model', status: 'completed', state: 'settled', actual: 1000});
  return {db, ids, claim};
}
// One recorded call of the coding account, with its row in the ledger and its exposure.
async function booked(db, ids, {id, job, lease, model = MODEL, status = 'reserved', state = 'reserved', reserved = 20000, actual = null, minutes = 180, ledger = true}) {
  await stored(db, `insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens,organization_exposure_microusd,organization_unit_microusd,created_at)
    values($1,$2,$3,$4,$5,$6::integer,$7,$6::numeric*15,15,now()-$8*interval '1 minute')`, [id, job, lease, model, status, reserved, actual, minutes]);
  if (!ledger) return id;
  await stored(db, `insert into public.benchmark_budget_calls(id,account_id,request_key,model,reserved_tokens,actual_tokens,state,legacy_mission_call_id,created_at)
    values($1::uuid,$2,($1::uuid)::text,$3,$4,$5,$6,$1::uuid,now()-$7*interval '1 minute')`, [id, ids.account, model, reserved, actual, state, minutes]);
  await stored(db, `insert into public.benchmark_dollar_exposures(call_id,account_id,reserved_microusd,exposure_microusd,price_per_million,basis,price_evidence)
    values($1,$2,$3::numeric*15,$3::numeric*15,15,'reserved','{"inputPerMillion":3,"outputPerMillion":15}')`, [id, ids.account, reserved]);
  return id;
}
const uuid = db => scalar(db, 'select gen_random_uuid() id');
// lib/missions/model.ts: a model call of the write-up or the assessment. Null: there is no authority; else its ledger row.
const bookCall = (db, claim, tokens = 20000, call = null) => scalar(db,
  "select public.benchmark_reserve_mission_call($1,$2,coalesce($3::uuid,gen_random_uuid()),$4,$5,false) is not null b", [claim.job.id, claim.job.lease, call, MODEL, tokens]);
const plan = (ids, changes) => ["update public.benchmark_native_spending_approvals set developer_authority=jsonb_set(developer_authority,'{limits}',developer_authority->'limits'||$2) where id=$1",
  ids.approval, JSON.stringify(changes)];

test('no figure of the last delivery plan refuses a call that writes up or reviews the result of a covered project', async () => {
  for (const covered of [true, false]) {
    const {db, ids, claim} = await accounted(covered);
    const earlier = await uuid(db);
    await booked(db, ids, {id: earlier, job: ids.lifecycle.compose, lease: await uuid(db), status: 'completed', state: 'settled', actual: 20000});
    await stored(db, 'update public.benchmark_budget_accounts set spent_tokens=21000 where id=$1', [ids.account]);
    const call = (...changes) => trial(db, changes, () => bookCall(db, claim));
    assert.equal(await call(), true, 'nothing is reached');
    for (const [what, change, refusal] of [
      ['its number of calls', plan(ids, {assessmentCalls: 1}), 'Ordinary cumulative call ceiling exhausted'],
      ['its exposure of one call', plan(ids, {perCallMicrousd: 1}), 'Ordinary monetary ceiling exhausted'],
      ['its whole exposure', plan(ids, {ceilingMicrousd: 1}), 'Ordinary monetary ceiling exhausted'],
      ['its tokens', ['update public.benchmark_native_spending_approvals set max_tokens=30000 where id=$1', ids.approval], 'Ordinary protected account reserves'],
      ['an earlier call without an answer', ["update public.benchmark_budget_calls set state='unresolved',actual_tokens=null where id=$1", earlier], 'Ordinary financial admission denied'],
      ['an earlier call above its reservation', ["update public.benchmark_budget_calls set state='overrun',actual_tokens=25000 where id=$1", earlier], 'Ordinary financial admission denied'],
    ]) assert.equal(await call(change), covered ? true : refusal, what);

    // What is no usage refuses the call as before.
    for (const [what, change] of [
      ['a withdrawn approval', ['update public.benchmark_native_spending_approvals set revoked_at=now() where id=$1', ids.approval]],
      ['an approval past its deadline', ["update public.benchmark_native_spending_approvals set deadline=now()-interval '1 minute' where id=$1", ids.approval]],
      ['another scope', ["update public.benchmark_native_spending_approvals set developer_authority=developer_authority||'{\"scopeHash\":\"other\"}' where id=$1", ids.approval]],
      ['another lease', ['update public.mission_assignments set lease=gen_random_uuid() where id=$1', claim.job.id]],
      ['a call without its exposure', ['delete from public.benchmark_dollar_exposures where call_id=$1', earlier]],
      ['a price that was not verified for a day', ["update public.model_registry set pricing_verified_at=now()-interval '25 hours'"]],
    ]) assert.notEqual(await call(change), true, what);
  }
});

test("a coding run's calls keep the figures of their delivery plan, because the next plan follows it", async () => {
  const {db, ids} = await accounted(true);
  const call = await uuid(db);
  const running = [["update public.agent_missions set status='running',deadline=now()+interval '1 hour' where id=$1", ids.developmentMission],
    ["update public.work_projects set active_mission_id=$2 where id=$1", ids.project, ids.developmentMission],
    ['update public.benchmark_execution_grants set stopped_at=null where id=$1', ids.grant]];
  const book = (...changes) => trial(db, [...running, ...changes, [`insert into public.mission_calls(id,job_id,lease,model,reserved_tokens) values($1,$2,$3,'fixture-model',1000)`,
    call, ids.developmentJob, ids.grant]], async () => {
    await db.query('alter table public.benchmark_budget_calls disable trigger project_org_native_admission');
    await db.query(`insert into public.benchmark_budget_calls(id,account_id,request_key,model,reserved_tokens,legacy_mission_call_id) values($1::uuid,$2,($1::uuid)::text,'fixture-model',1000,$1::uuid)`, [call, ids.account]);
    return 'recorded'; });
  assert.equal(await book(), 'recorded');
  assert.equal(await book(plan(ids, {developmentCalls: 1})), 'Ordinary cumulative call ceiling exhausted');
  assert.equal(await book(plan(ids, {ceilingMicrousd: 1})), 'Ordinary monetary ceiling exhausted');
  assert.equal(await book(['update public.benchmark_native_spending_approvals set max_tokens=500000 where id=$1', ids.approval]), 'Ordinary protected account reserves');
  assert.equal(await book(["update public.benchmark_budget_calls set state='unresolved' where id=$1", ids.ran]), 'Ordinary financial admission denied');
});

const settle = db => scalar(db, 'select public.project_standing_resume_due() r').then(answer => answer.settled);
const position_ = (db, id) => one(db, `select c.status,c.actual_tokens,b.state,b.actual_tokens::int booked,b.provider_request_id,b.provider_usage,e.exposure_microusd::int exposure,a.spent_tokens::int spent
  from public.mission_calls c left join public.benchmark_budget_calls b on b.legacy_mission_call_id=c.id left join public.benchmark_dollar_exposures e on e.call_id=b.id
  left join public.benchmark_budget_accounts a on a.id=b.account_id where c.id=$1`, [id]);

test('a call whose answer never came is settled at its reservation, and nothing waits for it for good', async () => {
  const {db, ids, claim} = await accounted(true);
  // The provider did not answer a call of the review: the worker closes it without usage.
  const lost = await uuid(db);
  assert.equal(await bookCall(db, claim, 20000, lost), true);
  await db.query('select public.benchmark_finish_mission_call($1,null)', [lost]);
  assert.deepEqual(await position_(db, lost), {status: 'uncertain', actual_tokens: null, state: 'unresolved', booked: null, provider_request_id: null, provider_usage: null, exposure: 300000, spent: 1000});
  assert.equal(await bookCall(db, claim), true, 'the second attempt is admitted at once');
  assert.deepEqual(await settle(db), [], 'not within the hour in which its receipt can still arrive');
  await stored(db, "update public.mission_calls set created_at=now()-interval '61 minutes' where id=$1", [lost]);
  assert.deepEqual(await settle(db), [lost]);
  const settled = {status: 'completed', actual_tokens: 20000, state: 'settled', booked: 20000, provider_request_id: null, provider_usage: null, exposure: 300000, spent: 21000};
  assert.deepEqual(await position_(db, lost), settled, 'both records, the account, and no invented receipt');
  assert.deepEqual((await events(db, ids.project, 'unknown_call_settled')).map(event => [event.data.callId, event.data.reservedTokens, event.data.settlement]), [[lost, 20000, 'reservation_retained']]);
  assert.deepEqual(await settle(db), [], 'once');
  assert.deepEqual(await position_(db, lost), settled);
});

test('a call that nobody marked is settled once its run or its worker has lost it, never before', async () => {
  const {db, ids, claim} = await accounted(true);
  const coding = {job: ids.developmentJob, lease: ids.grant, model: 'fixture-model'}, review = {job: ids.lifecycle.review, lease: claim.job.lease};
  const RUNNING = [['update public.benchmark_execution_grants set stopped_at=null where id=$1', ids.grant], ["update public.agent_tasks set status='submitted' where id=$1", ids.developmentJob]];
  const settles = async (call, ...changes) => {
    const id = await uuid(db);
    await booked(db, ids, {id, ...call});
    const answer = await trial(db, changes, async () => (await settle(db)).includes(id));
    for (const table of ['public.benchmark_dollar_exposures where call_id', 'public.benchmark_budget_calls where id', 'public.mission_calls where id']) await stored(db, `delete from ${table}=$1`, [id]);
    return answer;
  };
  assert.equal(await settles(coding, ...RUNNING), false, 'its run is at work');
  for (const [what, change] of [
    ['its run was stopped', ['update public.benchmark_execution_grants set stopped_at=now() where id=$1', ids.grant]],
    ['its run was revoked', ['update public.benchmark_execution_grants set revoked_at=now() where id=$1', ids.grant]],
    ["its run's time is over", ["update public.benchmark_execution_grants set deadline=now()-interval '1 minute' where id=$1", ids.grant]],
    ['its run ended without a word', ["update public.agent_tasks set status='blocked' where id=$1", ids.developmentJob]],
    ['its task is done', ["update public.agent_tasks set status='ready' where id=$1", ids.developmentJob]],
  ]) assert.equal(await settles(coding, ...RUNNING, change), true, what);
  assert.equal(await settles(review), false, 'its worker is at work');
  for (const ledger of [true, false]) {
    const call = {...review, ledger};
    assert.equal(await settles(call, ["update public.mission_assignments set lease_until=now()-interval '1 minute' where id=$1", claim.job.id]), true, "its worker's lease ended");
    assert.equal(await settles(call, ['update public.mission_assignments set lease=gen_random_uuid() where id=$1', claim.job.id]), true, 'another worker has the job');
    assert.equal(await settles(call, ["update public.mission_assignments set status='completed',lease=null,lease_until=null where id=$1", claim.job.id]), true, 'its job ended');
    assert.equal(await settles({...call, minutes: 59}, ["update public.mission_assignments set lease_until=now()-interval '1 minute' where id=$1", claim.job.id]), false, 'within the hour');
  }
  const over = ["update public.mission_assignments set lease_until=now()-interval '1 minute' where id=$1", claim.job.id];
  assert.equal(await settles(review, over, ["update public.benchmark_budget_calls set provider_request_id='resp_fixture',provider_namespace='openai-responses' where legacy_mission_call_id is not null and state='reserved'"]), false,
    'a call with a receipt is no unknown call');
  // A project with controls of its own keeps the former rule: only a call marked uncertain, and only without a ledger row.
  const trialMode = [`insert into public.project_provider_execution(project_id,owner_id,objective_hash,deadline) values($1,$2,repeat('a',64),now()+interval '1 hour')`, ids.project, ids.owner];
  assert.equal(await settles(review, over, trialMode), false);
  assert.equal(await settles({...review, status: 'uncertain', state: 'unresolved'}, over, trialMode), false);
  assert.equal(await settles({...review, status: 'uncertain', ledger: false}, over, trialMode), true);
  const other = await accounted(false);
  for (const status of ['uncertain', 'reserved']) await booked(other.db, other.ids, {id: await uuid(other.db), job: other.ids.lifecycle.review, lease: await uuid(other.db), status, state: status === 'uncertain' ? 'unresolved' : 'reserved'});
  assert.deepEqual(await settle(other.db), [], 'a project that is not covered');
});

test('a call of the coding account above its reservation is settled at its usage and freezes nothing in a covered project', async () => {
  for (const covered of [true, false]) {
    const {db, ids, claim} = await accounted(covered);
    const call = await uuid(db);
    const state = () => one(db, `select b.state,b.actual_tokens::int actual,a.spent_tokens::int spent,a.frozen_at is not null frozen from public.benchmark_budget_calls b
      join public.benchmark_budget_accounts a on a.id=b.account_id where b.legacy_mission_call_id=$1`, [call]);
    const above = covered ? 'settled' : 'overrun';
    assert.deepEqual(await trial(db, [], async () => {
      await bookCall(db, claim, 20000, call);
      await db.query('select public.benchmark_finish_mission_call($1,25000)', [call]);
      return [await state(), await bookCall(db, claim)];
    }), [{state: above, actual: 25000, spent: 26000, frozen: false}, covered]);
    // The receipt of a call that was marked uncertain.
    assert.deepEqual(await trial(db, [], async () => {
      await bookCall(db, claim, 20000, call);
      await db.query('select public.benchmark_finish_mission_call($1,null)', [call]);
      await db.query("select public.benchmark_reconcile_uncertain_mission_call($1,'openai-responses','resp_fixture',25000)", [call]);
      return state();
    }), {state: above, actual: 25000, spent: 26000, frozen: !covered});
    // Its exposure at the verified price is above the reserved one as well.
    assert.deepEqual(await trial(db, [], async () => {
      await bookCall(db, claim, 20000, call);
      await db.query('select public.benchmark_finish_mission_call($1,25000)', [call]);
      await db.query(`update public.benchmark_budget_calls set provider_namespace='openai-responses',provider_request_id='resp_fixture',
        provider_usage='{"input_tokens":0,"output_tokens":25000,"total_tokens":25000}' where legacy_mission_call_id=$1`, [call]);
      return [(await state()).frozen, Number(await scalar(db, 'select e.exposure_microusd from public.benchmark_dollar_exposures e join public.benchmark_budget_calls b on b.id=e.call_id where b.legacy_mission_call_id=$1', [call]))];
    }), [!covered, 375000]);
    assert.deepEqual(await trial(db, [], async () => {
      await bookCall(db, claim, 20000, call);
      await db.query('select public.benchmark_finish_mission_call($1,20000)', [call]);
      return state();
    }), {state: 'settled', actual: 20000, spent: 21000, frozen: false}, 'what was reserved is enough');
  }
});

test('the saved position of a coding task can be read whatever its number of calls', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await accounted(covered);
    // The parts of the position that this rule does not touch.
    const STAND_INS = {'developer_task_binding(uuid,uuid)': `select jsonb_build_object('binding',a.developer_authority->'binding','project',(select to_jsonb(p) from public.work_projects p where p.id=a.project_id),
        'mission',(select to_jsonb(m)||jsonb_build_object('calls',(select count(*) from public.mission_calls c join public.mission_assignments j on j.id=c.job_id where j.mission_id=m.id),'routing_calls',0)
          from public.agent_missions m join public.mission_assignments j on j.mission_id=m.id where j.id=a.task_id),
        'task',(select to_jsonb(t) from public.agent_tasks t where t.id=a.task_id)) from public.benchmark_native_spending_approvals a where a.task_id=$2`,
      'developer_validate_limits(jsonb)': 'select true', 'developer_delivery_state(uuid)': "select '{}'::jsonb", 'developer_delivery_prices(text,uuid)': "select '{}'::jsonb",
      'developer_delivery_lineage(uuid)': 'select null::jsonb', 'developer_delivery_platform()': "select '{}'::jsonb", 'developer_delivery_history(uuid)': "select '[]'::jsonb", 'developer_delivery_live_proposal(uuid)': 'select null::text'};
    for (const [signature, body] of Object.entries(STAND_INS))
      await db.query(`create or replace function public.${signature} returns ${signature.includes('limits') ? 'boolean' : signature.includes('live_proposal') ? 'text' : 'jsonb'} language sql stable set search_path to 'public' as $body$ ${body} $body$`);
    const read = async () => scalar(db, "select public.developer_lifecycle_snapshot($1)#>>'{stable,calls,count}' n", [ids.developmentJob]).then(Number, error => error.message);
    assert.equal(await read(), 1);
    await stored(db, `with added as (insert into public.mission_calls(id,job_id,lease,model,status,reserved_tokens,actual_tokens)
      select gen_random_uuid(),$1,$2,'fixture-model','completed',1,1 from generate_series(1,2000) returning id)
      insert into public.benchmark_budget_calls(id,account_id,request_key,model,reserved_tokens,actual_tokens,state,legacy_mission_call_id) select id,$3,id::text,'fixture-model',1,1,'settled',id from added`,
    [ids.developmentJob, ids.grant, ids.account]);
    await stored(db, `insert into public.benchmark_dollar_exposures(call_id,account_id,reserved_microusd,exposure_microusd,price_per_million,basis,price_evidence)
      select id,account_id,15,15,15,'reserved','{}' from public.benchmark_budget_calls where id<>$1`, [ids.ran]);
    await stored(db, 'update public.benchmark_budget_accounts set spent_tokens=3000 where id=$1', [ids.account]);
    assert.equal(await read(), covered ? 2001 : 'Ordinary accounting evidence incomplete');
    // Its history has to be complete as before.
    await stored(db, 'delete from public.benchmark_dollar_exposures where call_id=$1', [ids.ran]);
    assert.equal(await read(), 'Ordinary accounting evidence incomplete');
  }
});
