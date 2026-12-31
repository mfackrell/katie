import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {startRelease, seed, stored, tick, decide, elapse, resume, project, node, events, one, scalar, claimAssignment, completeJob, failJob} from './helpers/negative-outcomes-lifecycle.mjs';
import {modules} from './helpers/load-project-modules.mjs';

// When the second review of a specification mission refused the plan, nobody could go on: a manager cannot change the
// result of an ended mission, and the same plan could not start a second one. For a covered project of an organization the
// scheduler now ends the run of that mission, and the project worker starts the next version from the saved plan and its
// reviews. This suite runs the release's own definitions with the migration exactly as written, on a covered project and on
// ones that are not. Synthetic projects only; no real identifiers.
const dir = new URL('../supabase/migrations/', import.meta.url);
const read = file => readFileSync(new URL(file, dir), 'utf8');
const creating = name => readdirSync(dir).filter(file => file.endsWith('.sql')).sort().filter(file => read(file).includes(`create or replace function public.${name}(`)).at(-1);
const sql = read(creating('project_org_revise_plan')), usage = read(creating('project_usage_metered')), pauses = read(creating('project_org_management_resting'));
const orderRules = readdirSync(dir).filter(file => file.endsWith('.sql')).sort().map(read).filter(text => /create or replace function public\.(project_ordered_work_material|project_org_next_order)\(/.test(text));
// What of a replaced plan still waited is stopped (a later migration of the same scheduler).
const replaced = readdirSync(dir).filter(file => file.endsWith('.sql')).sort().map(read).filter(text => text.includes('that another one has replaced is over')).at(-1);
// What the pause between two versions counts (a later migration of the function that makes it).
const spacing = readdirSync(dir).filter(file => file.endsWith('_plan_pause_counts_repetitions.sql')).map(read).at(-1);
// The owner's answer continues the plan (a later migration of the owner's controls).
const answered = readdirSync(dir).filter(file => file.endsWith('_owner_answer_continues_the_plan.sql')).map(read).at(-1);
const ledger = readFileSync(new URL('./fixtures/usage-never-stops-release.sql', import.meta.url), 'utf8');
// The release's answer for every project that is no benchmark of its own; its fixture leaves the function out.
const ASSESSMENT = "create or replace function public.benchmark_project_assessment_cap(p_project uuid) returns integer language sql stable set search_path to 'public' as 'select 120000'";
const CREATED = {project_org_plan_step: 'uuid,uuid', project_org_refused_plan: 'uuid', project_org_revise_plan: 'uuid,uuid,text'};
const PATCHED = ['control_work_project', 'finish_work_project', 'finish_work_project_lifecycle', 'project_org_return_assignment', 'project_org_schedule_hierarchy', 'project_standing_resume'];
const {digest, validateProjectPlan} = modules()('@/lib/projects/contract');
const contract = {path: '/board', scenarios: [{name: 'Move token', steps: [{action: 'click', selector: '#move'}, {action: 'expectText', selector: '#state', value: 'Moved'}]}]};
const plan = version => JSON.stringify(validateProjectPlan({name: 'Token board', summary: `A usable board. Version ${version}.`, requirements: ['Move the token.'], allowedPaths: ['app/board/'],
  milestones: [{title: 'Board', instruction: 'Build the board.', contract}], finalContract: contract}));
const refused = n => ({verdict: 'revise', findings: [`Open point ${n}.`], checks: [{id: 'criterion:1', passed: false, evidence: `Open point ${n}.`}]});
const question = {...refused(9), verdict: 'blocked', clarification: {question: 'Which page shows the board?', missingFact: 'The page', essential: true}};

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

// A synthetic project in its plan phase: the research is reviewed, no scope is approved.
async function scenario({covered = true, shape = 'direct', changed = true, version = 1} = {}) {
  const db = await release.fresh();
  for (const file of [ledger, usage, pauses, ASSESSMENT, ...orderRules, ...(changed ? [sql, replaced, spacing] : [])]) await db.query(file);
  const ids = await seed(db, {shape, covered, state: null});
  for (const table of ['project_runs', 'project_work_packages', 'project_organization_decisions']) await stored(db, `delete from public.${table} where project_id=$1`, [ids.project]);
  await stored(db, `update public.work_projects set phase='specification',spec=null,approval_hash=null,approved_hash=null,baseline_sha=null,verified_sha=null,
    preview=null,milestone_index=0,token_allowance=6000000,organization_version=$2,max_missions=case when $2=0 then 16 else 64 end where id=$1`, [ids.project, version]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=false where project_id=$1', [ids.project]);
  ids.research = await ended(db, ids, {kind: 'research', status: 'completed', jobs: [], active: false});
  return {db, ids};
}
// A lifecycle mission as it ended, with its run. jobs: [key, role, status, result, dependencies].
async function ended(db, ids, {kind = 'specification', status = 'blocked', jobs, active = true, outcome = null}) {
  const mission = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, `insert into public.agent_missions(id,objective,team,status,detail,result,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
    select $1,'Fixture lifecycle mission',jsonb_agg(to_jsonb(a) order by a.id=$5),$2,'Fixture detail',case when $2='completed' then 'Reviewed.' end,120000,now()+interval '1 hour',$3,$4,'{}',now()-interval '1 minute'
    from public.managed_agents a where a.id=any($6::uuid[])`, [mission, status, ids.project, kind, ids.agents.reviewer, [ids.agents.developer, ids.agents.reviewer]]);
  for (const [i, [key, role, state, result, dependencies = []]] of jobs.entries()) await stored(db, `insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,attempts,result,dependencies,created_at,updated_at)
    values($1,$2,$3,$4,'Fixture work.',$5,1,$6,$7,clock_timestamp(),clock_timestamp()+$8*interval '1 millisecond')`, [mission, key, role, role === 'review' ? ids.agents.reviewer : ids.agents.developer, state, JSON.stringify(result), dependencies, i]);
  await stored(db, `insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding,outcome)
    select $1,$2,$3,coalesce(max(ordinal),0)+1,0,'{}',$4 from public.project_runs where project_id=$1`, [ids.project, mission, kind, outcome && JSON.stringify(outcome)]);
  if (active) await stored(db, 'update public.work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  return mission;
}
const written = (key, version, result = {text: plan(version)}) => [key, key === 'compose' ? 'compose' : 'revise', result.text ? 'completed' : 'failed', result, key === 'compose' ? [] : ['review']];
const judged = (key, verdict) => [key, 'review', 'completed', verdict, [key === 'review' ? 'compose' : 'revision']];
const REFUSED = (a = 1) => [written('compose', a), judged('review', refused(a)), written('revision', a + 1), judged('review_again', refused(a + 1))];
const jobId = (db, mission, key) => scalar(db, 'select id from public.mission_assignments where mission_id=$1 and job_key=$2', [mission, key]);
const run = (db, mission) => one(db, 'select * from public.project_runs where mission_id=$1', [mission]);
const minutes = async (db, value) => Math.round((Date.parse(value) - (await scalar(db, 'select clock_timestamp() t')).getTime()) / 60000);

// The project worker's claim, and its start of the next version with the ids that lib/projects/specification-recovery.ts hands over.
async function start(db, ids, source, more = {}) {
  const claim = await scalar(db, 'select public.claim_work_project() c'); assert.ok(claim, 'the project can be claimed');
  const saved = await one(db, 'select id,mission_id,result from public.mission_assignments where id=$1', [source]);
  const evidence = {planRevision: true, reviewedResearch: {text: 'Reviewed.', reviewedMissionId: ids.research, phase: 'research'},
    savedSpecificationCheckpoint: {sourceJobId: saved.id, sourceMissionId: saved.mission_id, status: 'revise', instruction: 'Write the next complete version.', ...more}, specificationRecovery: {fingerprint: null, priorReviews: [], diagnostics: []}};
  await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'child', JSON.stringify({kind: 'specification', objective: 'Write the plan.', evidence})]);
  return project(db, ids.project);
}

test('the migration adds three functions, changes six, keeps every privilege, runs twice and leaves anything unexpected alone', async () => {
  assert.match(sql, /^begin;/m); assert.match(sql, /^commit;\s*$/m);
  assert.doesNotMatch(sql, /^\s*(insert|update|delete|alter|drop|truncate|create table)\b[^\n]*;\s*$/im, 'no record and no other object is changed');
  const {db} = await scenario({changed: false});
  const definitions = () => scalar(db, `select jsonb_object_agg(oid::regprocedure::text,jsonb_build_array(proname,md5(pg_get_functiondef(oid)),prosecdef,proconfig,proacl::text))
    from pg_proc where pronamespace='public'::regnamespace and prokind='f'`);
  const old = await definitions();
  await db.query('alter default privileges in schema public grant execute on functions to anon, authenticated, service_role');
  await db.query(sql);
  const first = await definitions(), names = keys => keys.map(key => first[key][0]).sort();
  assert.deepEqual(names(Object.keys(first).filter(key => !old[key])), Object.keys(CREATED));
  assert.deepEqual(names(Object.keys(first).filter(key => old[key] && old[key][1] !== first[key][1])), PATCHED);
  for (const key of Object.keys(old)) assert.deepEqual(first[key].slice(2), old[key].slice(2), key + ' keeps its privileges and settings');
  for (const [name, args] of Object.entries(CREATED)) for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true]])
    assert.equal(await scalar(db, 'select has_function_privilege($1,$2,$3) p', [role, `public.${name}(${args})`, 'execute']), allowed, name + ' ' + role);
  await db.query(sql);
  assert.deepEqual(await definitions(), first, 'a second run changes nothing');
  const text = "select pg_get_functiondef(oid) d from pg_proc where pronamespace='public'::regnamespace and proname=$1", expected = [];
  for (const name of PATCHED) expected.push(await scalar(db, text, [name]));

  const other = (await scenario({changed: false})).db, body = "select pg_get_functiondef('public.finish_work_project_lifecycle(uuid,uuid,text,jsonb)'::regprocedure) d";
  await other.query((await scalar(other, body)).replace('if seq>p.max_missions then', 'if seq>=p.max_missions then'));
  const all = "select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) m from pg_proc where pronamespace='public'::regnamespace and prokind='f'", before = await scalar(other, all);
  await assert.rejects(other.query(sql), /Unexpected definition of finish_work_project_lifecycle: the statement to change occurs 0 times/);
  await other.query('rollback');
  assert.equal(await scalar(other, all), before);

  // Another release may ask for the coverage in the same functions before: that never hides a change of this one.
  const third = (await scenario({changed: false})).db, mark = '\n-- project_usage_metered of another release\n';
  for (const name of PATCHED) await third.query((await scalar(third, text, [name])).replace('AS $function$', () => 'AS $function$' + mark));
  await third.query(sql);
  for (const [n, name] of PATCHED.entries()) {
    const now = await scalar(third, text, [name]);
    assert.ok(now.includes(mark)); assert.equal(now.replace(mark, ''), expected[n], name);
  }
});

test('the run of a refused plan ends, the next version starts from the saved plan, and everything saved stays', async () => {
  const {db, ids} = await scenario(), mission = await ended(db, ids, {jobs: REFUSED()});
  const kept = () => scalar(db, `select jsonb_build_object('mission',to_jsonb(m)-'updated_at','jobs',(select jsonb_agg(to_jsonb(j) order by j.id) from public.mission_assignments j where j.mission_id=m.id)) s from public.agent_missions m where m.id=$1`, [mission]);
  const saved = await kept(), turn = await tick(db);
  assert.deepEqual([turn.action, turn.schedule], ['handled', {handled: true}]);
  assert.equal(await scalar(db, "select count(*)::int n from public.agent_missions where project_id=$1 and project_kind='management' and status='running'", [ids.project]), 0, 'no manager is asked');
  const {outcome} = await run(db, mission), review = await jobId(db, mission, 'review_again');
  assert.deepEqual([outcome.superseded, outcome.reason, outcome.round, outcome.reviewId, 'nextPlanAt' in outcome], [true, 'plan_refused', 1, review, false]);
  const [event] = await events(db, ids.project, 'plan_revision');
  assert.deepEqual(event.data, {missionId: mission, reason: 'plan_refused', round: 1, reviewId: review});
  // Both carry the start of their transaction, as the words of the owner do: one that is said while the pass ends the plan counts.
  assert.equal(await scalar(db, "select (r.outcome->>'planEndedAt')::timestamptz=e.created_at s from public.project_runs r join public.project_events e on e.project_id=r.project_id and e.event='plan_revision' where r.mission_id=$1", [mission]), true);
  let p = await project(db, ids.project);
  assert.deepEqual([p.status, p.phase, p.active_mission_id, p.lease, p.detail], ['running', 'specification', null, null, 'The independent review found open points in the plan. The plan is revised with them now. All finished work is kept.']);
  assert.deepEqual(await kept(), saved);

  p = await start(db, ids, await jobId(db, mission, 'revision'));
  assert.equal(p.status, 'running'); assert.notEqual(p.active_mission_id, mission);
  const jobs = (await db.query('select job_key,agent_id,instruction,status from public.mission_assignments where mission_id=$1 order by array_position(array[\'plan\',\'compose\',\'review\'],job_key)', [p.active_mission_id])).rows;
  assert.deepEqual(jobs.map(j => [j.job_key, j.status]), [['plan', 'completed'], ['compose', 'queued'], ['review', 'queued']]);
  assert.match(jobs[1].instruction, /^Write the next complete version of the specification\. Start from the previous version, resolve every finding of its reviews/);
  assert.match(jobs[2].instruction, /^Independently verify the complete specification against the original requirements/, 'the review is ordered as before');
  assert.notEqual(jobs[1].agent_id, jobs[2].agent_id);
});

test('ten refusals in a row: two versions follow at once, then the pause grows to an hour, and only the owner ends it early', async () => {
  const {db, ids} = await scenario(), expected = [null, null, 5, 10, 20, 40, 60, 60, 60, 60];
  for (const [i, wait] of expected.entries()) {
    const mission = await ended(db, ids, {jobs: REFUSED(2 * i + 1)});
    assert.equal((await tick(db)).action, 'handled');
    const {outcome} = await run(db, mission), p = await project(db, ids.project);
    assert.equal(outcome.round, i + 1); assert.equal(wait === null ? outcome.nextPlanAt ?? null : await minutes(db, outcome.nextPlanAt), wait, 'round ' + (i + 1));
    assert.equal(p.detail, `The independent review found open points in the plan. The plan is revised with them ${wait ? `after a pause of ${wait} minutes` : 'now'}. All finished work is kept.`);
    if (!wait) continue;
    // While it waits each pass ends at once, the project stays running, and nobody is asked.
    assert.deepEqual((await tick(db)).schedule, {handled: true});
    const waiting = await project(db, ids.project);
    assert.deepEqual([waiting.status, waiting.active_mission_id, waiting.lease], ['running', null, null]);
    await stored(db, `update public.project_runs set outcome=outcome||jsonb_build_object('nextPlanAt',now()-interval '1 second') where mission_id=$1`, [mission]);
    assert.equal((await tick(db)).action, 'lifecycle', 'the project worker starts the next version');
  }
  await start(db, ids, await scalar(db, "select j.id from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id where m.project_id=$1 and j.job_key='revision' order by j.updated_at desc limit 1", [ids.project]));
  assert.equal((await project(db, ids.project)).status, 'running');

  // What the owner says ends the pause and starts the count again.
  await stored(db, "update public.mission_assignments set status='completed' where mission_id=(select active_mission_id from public.work_projects where id=$1)", [ids.project]);
  await stored(db, "update public.agent_missions set status='blocked' where id=(select active_mission_id from public.work_projects where id=$1)", [ids.project]);
  await tick(db);
  const last = await one(db, 'select * from public.project_runs where project_id=$1 order by ordinal desc limit 1', [ids.project]);
  assert.equal(last.outcome.round, 11); assert.deepEqual((await tick(db)).schedule, {handled: true});
  await stored(db, `insert into public.project_events(project_id,event,data,created_at) values($1,'note','{"text":"Keep it simple."}',clock_timestamp())`, [ids.project]);
  assert.equal((await tick(db)).action, 'lifecycle');
  const again = await ended(db, ids, {jobs: REFUSED(30)}); await tick(db);
  assert.equal((await run(db, again)).outcome.round, 1);
});

test('the pause spaces repetitions: a version that the review refused does not wait for the interruptions before it, nor the other way round', async () => {
  const {db, ids} = await scenario(), interrupted = n => [written('compose', n, {})];
  const course = [['plan_refused', null], ['plan_interrupted', null], ['plan_interrupted', null], ['plan_interrupted', 5], ['plan_interrupted', 10], ['plan_refused', null],
    ['plan_interrupted', null], ['plan_interrupted', null], ['plan_refused', 5], ['plan_refused', 10], ['plan_interrupted', null]];
  for (const [i, [reason, wait]] of course.entries()) {
    const mission = await ended(db, ids, {jobs: reason === 'plan_refused' ? REFUSED(2 * i + 1) : interrupted(2 * i + 1)});
    assert.equal((await tick(db)).action, 'handled');
    const {outcome} = await run(db, mission);
    assert.deepEqual([outcome.reason, outcome.round], [reason, i + 1], 'the recorded round counts every version');
    assert.equal(wait === null ? outcome.nextPlanAt ?? null : await minutes(db, outcome.nextPlanAt), wait, 'version ' + (i + 1));
    if (wait) await stored(db, `update public.project_runs set outcome=outcome||jsonb_build_object('nextPlanAt',now()-interval '1 second') where mission_id=$1`, [mission]);
    assert.equal((await tick(db)).action, 'lifecycle', 'the project worker starts the next version');
  }
  // Applied once more it changes nothing, and a function it does not know stays as it is.
  const text = () => scalar(db, "select pg_get_functiondef('public.project_org_revise_plan(uuid,uuid,text)'::regprocedure) d"), first = await text();
  await db.query(spacing); assert.equal(await text(), first);
  const changed = first.replace('if repeats>2 then', 'if repeats>3 then'); await db.query(changed);
  await assert.rejects(db.query(spacing), /Unexpected definition of project_org_revise_plan/); await db.query('rollback'); assert.equal(await text(), changed);
});

test('a question that only the owner can answer reaches the owner, and nothing starts before the answer', async () => {
  for (const jobs of [[written('compose', 1), judged('review', question)], [...REFUSED().slice(0, 3), judged('review_again', question)]]) {
    const {db, ids} = await scenario(), mission = await ended(db, ids, {jobs});
    const turn = await tick(db);
    assert.deepEqual([turn.schedule, turn.action], [null, 'lifecycle'], 'the project worker puts the question to the owner; no manager is asked');
    assert.equal((await run(db, mission)).outcome, null); assert.equal((await events(db, ids.project, 'plan_revision')).length, 0);
    assert.equal((await project(db, ids.project)).active_mission_id, mission);
    assert.equal(await scalar(db, 'select public.project_org_refused_plan($1) r', [ids.project]), null);
    // Not even a stop of the project makes it start again without the answer.
    await stored(db, "update public.work_projects set status='awaiting_input' where id=$1", [ids.project]); await elapse(db, ids.project, 600);
    assert.equal(await resume(db, ids.project), null);
  }
});

test('the answer of the owner continues the plan from its saved version, with the question it answers and without new research', async () => {
  const say = (db, ids, text) => scalar(db, "select public.control_work_project(id,actor_id,chat_id,'answer',$2) r from public.work_projects where id=$1", [ids.project, text]);
  const asked = async (more = {}) => {
    const {db, ids} = await scenario(); await db.query(answered); await db.query(answered);
    const mission = await ended(db, ids, {jobs: [['compose', 'compose', 'completed', {rejectedSpecification: plan(1), clarification: question.clarification}], ['review', 'review', 'queued', null, ['compose']]]});
    if (more.research !== false) await stored(db, "update public.project_runs set outcome='{}' where mission_id=$1", [ids.research]);
    assert.deepEqual([(await tick(db)).action, (await run(db, mission)).outcome], ['lifecycle', null], 'nobody else is asked');
    const claim = await scalar(db, 'select public.claim_work_project() c');
    assert.equal(await scalar(db, 'select public.finish_work_project($1,$2,$3,$4) f', [claim.id, claim.lease, 'input', JSON.stringify({detail: question.clarification.question})]), true);
    const p = await project(db, ids.project); assert.deepEqual([p.status, p.detail], ['awaiting_input', question.clarification.question]);
    assert.equal(await scalar(db, 'select public.claim_work_project() c'), null, 'nothing runs while it waits');
    return {db, ids, mission};
  };
  const {db, ids, mission} = await asked(), before = await scalar(db, 'select jsonb_agg(to_jsonb(j) order by id) j from public.mission_assignments j where mission_id=$1', [mission]);
  await say(db, ids, 'The page /board.');
  let p = await project(db, ids.project);
  assert.deepEqual([p.status, p.phase, p.active_mission_id], ['running', 'specification', null]);
  assert.ok(p.clarifications.endsWith('\nQUESTION TO THE OWNER: Which page shows the board?\nUSER CLARIFICATION: The page /board.'));
  const {outcome} = await run(db, mission); assert.deepEqual([outcome.superseded, outcome.reason, 'nextPlanAt' in outcome], [true, 'owner_answer', false]);
  assert.deepEqual((await run(db, ids.research)).outcome, {}, 'the research counts as before');
  assert.deepEqual(await scalar(db, 'select jsonb_agg(to_jsonb(j) order by id) j from public.mission_assignments j where mission_id=$1', [mission]), before, 'the saved version stays as it is');
  // The standing authorization binds the organization to the owner's new words; its own suites cover that.
  await stored(db, "update public.project_organization_authority a set objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex') from public.work_projects p where p.id=a.project_id and p.id=$1", [ids.project]);
  assert.equal((await tick(db)).action, 'wait', 'the Project Director plans for the new words first, as after everything the owner says');
  p = await project(db, ids.project); assert.equal((await one(db, 'select project_kind from public.agent_missions where id=$1', [p.active_mission_id])).project_kind, 'management');
  await assert.rejects(say(db, ids, 'Again.'), /unavailable/, 'there is no question any more');

  const early = await asked({research: false}); await say(early.db, early.ids, 'The page /board.');
  assert.equal((await project(early.db, early.ids.project)).phase, 'research', 'without reviewed research it is still the research');
});

test('a plan mission that ended in another way continues too, and a reviewed plan without a valid form is corrected', async () => {
  const {db, ids} = await scenario();
  const failed = await ended(db, ids, {jobs: [written('compose', 1), ['review', 'review', 'failed', {detail: 'Provider unavailable', providerFailure: true}, ['compose']]]});
  await tick(db);
  assert.equal((await run(db, failed)).outcome.reason, 'plan_interrupted');
  assert.equal((await project(db, ids.project)).detail, 'The work on the plan was interrupted. It continues from the saved state now. All finished work is kept.');

  const reviewed = await ended(db, ids, {status: 'completed', jobs: [written('compose', 2), judged('review', {verdict: 'pass', checks: []})]});
  assert.equal((await tick(db)).action, 'lifecycle', 'a finished plan mission is the project worker\'s, whatever the managers have to decide');
  const claim = await scalar(db, 'select public.claim_work_project() c');
  assert.equal(await scalar(db, 'select public.project_org_revise_plan($1,$2) r', [claim.id, claim.lease]), false, 'a finished mission is not a refused one');
  assert.equal(await scalar(db, 'select public.project_org_revise_plan($1,$2,$3) r', [claim.id, claim.lease, 'Specification exceeds its limit']), true);
  const {outcome} = await run(db, reviewed);
  assert.deepEqual([outcome.reason, outcome.round, outcome.detail], ['plan_invalid', 2, 'Specification exceeds its limit']);
  assert.equal((await project(db, ids.project)).detail, 'The reviewed plan does not have the required form yet. It is corrected now. All finished work is kept.');
  await assert.rejects(db.query('select public.project_org_revise_plan($1,gen_random_uuid())', [ids.project]), /Project lease required/);
});

// What the owner says to a project, with the application's own function.
const says = (db, ids, action, text) => scalar(db, `select public.control_work_project(p.id,p.actor_id,p.chat_id,$2,$3) r from public.work_projects p where p.id=$1`, [ids.project, action, text]);

// A session of the Project Director is the active mission, between two jobs of this one.
const session = (db, ids, mission) => stored(db, `with m as (insert into public.agent_missions(id,objective,team,status,detail,token_allowance,deadline,project_id,project_kind,project_evidence)
  select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),'running','Deciding',60000,now()+interval '1 hour',$1,'management',jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$3::text)
  from public.managed_agents a where a.id=$4 returning id) update public.work_projects set active_mission_id=(select id from m) where id=$1`, [ids.project, ids.root, mission, ids.agents.director]);

test('what the owner adds is planned for by the Project Director before the next version of the plan is written', async () => {
  for (const pausing of [false, true]) {
    const {db, ids} = await scenario();
    await stored(db, "update public.project_runs set outcome=jsonb_build_object('reviewedMissionId',mission_id) where mission_id=$1", [ids.research]);
    let mission;
    for (let round = 1; round <= (pausing ? 3 : 1); round++) { mission = await ended(db, ids, {jobs: REFUSED(2 * round - 1)}); await tick(db); }
    assert.equal(Boolean((await run(db, mission)).outcome.nextPlanAt), pausing);
    await says(db, ids, 'context', 'The board shows the time as well.');
    const p = await project(db, ids.project);
    assert.deepEqual([p.phase, p.status, p.active_mission_id], ['specification', 'running', null]);
    assert.equal(await scalar(db, 'select public.project_org_plan_ready($1) r', [ids.root]), false, 'the saved strategy belongs to the older objective');
    // The renewal of the standing authorization for the longer objective is outside this fixture.
    await stored(db, `update public.project_organization_authority a set objective_hash=encode(sha256(convert_to(p.objective||p.clarifications,'UTF8')),'hex') from public.work_projects p where p.id=a.project_id and p.id=$1`, [ids.project]);
    assert.equal((await tick(db)).schedule.nodeId, ids.root, 'the Project Director is asked first');
    await decide(db, [{action: 'plan', purpose: 'Deliver the board with the time', direction: 'One package covers the whole board.', outcomes: [{criterion: 'The board is delivered', verification: 'The final assessment passes'}],
      milestones: [{objective: 'The whole board'}], organizations: []}, {action: 'ready'}]);
    let turn;
    for (let i = 0; i < 4 && (turn = await tick(db)).action !== 'lifecycle'; i++) assert.notEqual(turn.claimed, false);
    assert.equal(turn.action, 'lifecycle', 'then the project worker starts the next version, without a pause');
    const next = await start(db, ids, await jobId(db, mission, 'revision'));
    assert.equal(await scalar(db, "select project_kind k from public.agent_missions where id=$1", [next.active_mission_id]), 'specification');
  }
});

test('an amendment ends the plan that was made for the older objective, also while a session of a manager is active', async () => {
  for (const between of [true, false]) {
    const {db, ids} = await scenario();
    // The first review asked for a revision: the plan goes on, and its Project Director is asked for the next contract.
    const mission = await ended(db, ids, {status: 'running', jobs: [written('compose', 1), judged('review', {...refused(1), verdict: 'changes_requested'}), ['revision', 'revise', 'queued', null, ['review']], ['review_again', 'review', 'queued', null, ['revision']]]});
    if (between) await session(db, ids, mission);
    await says(db, ids, 'amend', 'The board shows the time as well.');
    const p = await project(db, ids.project);
    assert.deepEqual([p.phase, p.status, p.active_mission_id], ['research', 'running', null]);
    const open = () => scalar(db, `select count(*)::integer n from public.agent_missions m left join public.mission_assignments j on j.mission_id=m.id
      where m.project_id=$1 and m.project_kind in ('research','specification') and (m.status in ('draft','running','awaiting_approval') or m.status='stopped' and j.status in ('queued','running'))`, [ids.project]);
    assert.equal(await open(), 0, 'nothing of the older plan is left open');
    assert.equal(await scalar(db, "select status s from public.mission_assignments where mission_id=$1 and job_key='compose'", [mission]), 'completed', 'what was finished stays saved');
    assert.equal(await scalar(db, "select status s from public.agent_missions where id=$1", [ids.research]), 'completed');
  }
  // A project that is not covered follows the same rule: the older plan could never be placed in the new phase.
  const {db, ids} = await scenario({covered: false}), mission = await ended(db, ids, {status: 'running', jobs: [['compose', 'compose', 'queued', null, []]], active: false});
  await says(db, ids, 'amend', 'The board shows the time as well.');
  assert.equal(await scalar(db, 'select status s from public.agent_missions where id=$1', [mission]), 'stopped');
});

test('what of a replaced plan still waited is stopped, whatever replaced it: the final assessment could not place it', async () => {
  const jobs = (db, mission) => db.query('select job_key,status from public.mission_assignments where mission_id=$1 order by job_key', [mission]).then(r => Object.fromEntries(r.rows.map(j => [j.job_key, j.status])));
  const waiting = [written('compose', 1), ['review', 'review', 'queued', null, ['compose']]];
  for (const how of ['its time passed between two jobs', 'the owner resumed it after a long pause', 'the owner added context while a manager was asked']) {
    const {db, ids} = await scenario(), context = how.includes('context');
    await stored(db, "update public.project_runs set outcome=jsonb_build_object('reviewedMissionId',mission_id) where mission_id=$1", [ids.research]);
    const mission = await ended(db, ids, {status: context ? 'running' : 'blocked', jobs: waiting});
    if (context) {
      await session(db, ids, mission); await tick(db);
      assert.deepEqual(await jobs(db, mission), {compose: 'completed', review: 'queued'}, 'the current plan waits for its contract');
      await says(db, ids, 'context', 'The board shows the time as well.');
    } else if (how.includes('pause')) { await stored(db, "update public.work_projects set status='paused' where id=$1", [ids.project]); await says(db, ids, 'resume'); } else await tick(db);
    assert.equal((await project(db, ids.project)).active_mission_id, null, how);
    await tick(db);
    assert.deepEqual(await jobs(db, mission), {compose: 'completed', review: 'stopped'}, how);
    assert.equal(await scalar(db, "select count(*)::integer n from public.project_organization_exceptions where project_id=$1", [ids.project]), 0, 'nobody is told of a failure');
  }
  const {db, ids} = await scenario({covered: false}), older = await ended(db, ids, {jobs: waiting, active: false, outcome: {superseded: true}});
  await ended(db, ids, {status: 'running', jobs: waiting}); await tick(db);
  assert.deepEqual(await jobs(db, older), {compose: 'completed', review: 'queued'}, 'every other project keeps its records');
});

test('the page says that the next version is being written, and nothing else changes in that sentence', async () => {
  for (const [status, text] of [['revise', 'The next version of the plan is being written with everything its reviews found. All finished work is kept.'], ['unreviewed', 'Working on specification milestone.']]) {
    const {db, ids} = await scenario(), mission = await ended(db, ids, {jobs: REFUSED()}); await tick(db);
    const hash = await scalar(db, "select encode(sha256(convert_to(public.project_canonical((result->>'text')::jsonb),'UTF8')),'hex') h from public.mission_assignments where mission_id=$1 and job_key='revision'", [mission]);
    assert.equal((await start(db, ids, await jobId(db, mission, 'revision'), {status, ...(status === 'unreviewed' ? {fullSpecificationHash: hash} : {})})).detail, text);
  }
});

test('without the coverage, in another phase, or without an organization every pass is the one of the release', async () => {
  const states = [['not covered', {covered: false}, []], ['a withdrawn authorization', {}, ['update public.developer_standing_authorizations set revoked_at=now()']],
    ['no organization', {version: 0}, []], ['a provider trial', {}, [`insert into public.project_provider_execution(project_id,owner_id,objective_hash,deadline) select id,gen_random_uuid(),repeat('a',64),now()+interval '1 hour' from public.work_projects`]],
    ['a benchmark', {}, [`insert into public.benchmark_full_project_bindings(project_id,trial_id,account_id,benchmark_contract_hash,baseline_sha,model) select id,gen_random_uuid(),gen_random_uuid(),repeat('a',64),repeat('b',40),'gpt-5.3-codex' from public.work_projects`]],
    ['an approved scope', {}, ["update public.work_projects set approval_hash=repeat('c',64),approved_hash=repeat('c',64)"]]];
  for (const [what, options, changes] of states) {
    const seen = [];
    for (const changed of [false, true]) {
      const {db, ids} = await scenario({...options, changed}), mission = await ended(db, ids, {jobs: REFUSED()});
      for (const change of changes) await stored(db, change);
      const turn = await tick(db).catch(error => ({error: error.message})), p = await project(db, ids.project);
      seen.push({action: turn.action, error: turn.error, asked: Boolean(turn.schedule?.nodeId), blocked: turn.schedule?.blocked, handled: turn.schedule?.handled, status: p.status, detail: p.detail, kept: p.active_mission_id === mission,
        outcome: (await run(db, mission)).outcome, events: (await events(db, ids.project)).map(e => e.event)});
    }
    assert.deepEqual(seen[1], seen[0], what); assert.equal(seen[1].outcome?.reason, undefined, what);
  }
});

test('no earlier start and no figure refuses the next version of a covered project; another one keeps each rule', async () => {
  for (const covered of [true, false]) {
    for (const [what, change, refusal] of [
      ['the mission slots', 'update public.work_projects set max_missions=2', 'Mandatory specification, development and final assessment require additional mission slots. Owner resource approval is required; no mission was launched.'],
      ['the tokens', 'update public.work_projects set token_allowance=200000', /^Mandatory specification stages require/]]) {
      const {db, ids} = await scenario({covered}), mission = await ended(db, ids, {jobs: REFUSED(), active: false, outcome: {superseded: true}});
      await stored(db, change);
      const text = plan(2), source = await jobId(db, mission, 'revision'), p = await start(db, ids, source, covered ? {} : {status: 'unreviewed', fullSpecificationHash: digest(JSON.parse(text))});
      if (covered) assert.deepEqual([p.status, Boolean(p.active_mission_id)], ['running', true], what);
      else { assert.equal(p.status, 'blocked', what); if (typeof refusal === 'string') assert.equal(p.detail, refusal); else assert.match(p.detail, refusal); }
    }
    // The same saved plan a second time, here one that no review has judged.
    const {db, ids} = await scenario({covered}), mission = await ended(db, ids, {jobs: [written('compose', 1)], active: false, outcome: {superseded: true}});
    const source = await jobId(db, mission, 'compose'), checkpoint = {status: 'unreviewed', fullSpecificationHash: digest(JSON.parse(plan(1)))};
    let p = await start(db, ids, source, checkpoint); assert.equal(p.status, 'running');
    await stored(db, `update public.project_runs set outcome='{"superseded":true}' where mission_id=$1`, [p.active_mission_id]);
    await stored(db, 'update public.work_projects set active_mission_id=null,lease=null,lease_until=null where id=$1', [ids.project]);
    p = await start(db, ids, source, checkpoint);
    if (covered) assert.deepEqual([p.status, Boolean(p.active_mission_id)], ['running', true]);
    else { assert.equal(p.status, 'blocked'); assert.match(p.detail, /^This exact saved specification and authoritative requirements already had a recovery attempt/); }
  }
  // Only a covered project's plan goes back to its writer in this way. Every other project keeps the rule for a saved plan.
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered}), mission = await ended(db, ids, {jobs: REFUSED(), active: false, outcome: {superseded: true}}), source = await jobId(db, mission, 'revision');
    const p = await start(db, ids, source, {fullSpecificationHash: digest(JSON.parse(plan(2)))});
    assert.match(await scalar(db, "select instruction i from public.mission_assignments where mission_id=$1 and role='compose'", [p.active_mission_id]), covered ? /^Write the next complete version/ : /^Produce the assigned specification/);
    if (!covered) { const other = await scenario({covered}), saved = await ended(other.db, other.ids, {jobs: REFUSED(), active: false, outcome: {superseded: true}});
      await assert.rejects(start(other.db, other.ids, await jobId(other.db, saved, 'revision')), /./); }
  }
  // The saved plan must be one of this project's, whoever names it.
  const {db, ids} = await scenario();
  await ended(db, ids, {jobs: REFUSED(), active: false, outcome: {superseded: true}});
  await assert.rejects(start(db, ids, ids.developmentJob), /does not belong to this project lineage/);
});

test('a project that stopped here before continues by itself, also when a manager was asked in between', async () => {
  const STOP = 'Project management cannot achieve its objective within bounded retry authority';
  for (const asked of [false, true]) {
    const {db, ids} = await scenario(), mission = await ended(db, ids, {jobs: REFUSED()});
    if (asked) for (let i = 0; i < 2; i++) await stored(db, `with m as (insert into public.agent_missions(id,objective,team,status,detail,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
      select gen_random_uuid(),'Decide',jsonb_build_array(to_jsonb(a)),'blocked','SMART estimated workload exceeds single-worker context',60000,now()+interval '1 hour',$1,'management',jsonb_build_object('organizationNodeId',$2::text,'previousMissionId',$3::text),now()-interval '30 seconds'
      from public.managed_agents a where a.id=$4 returning id) update public.work_projects set active_mission_id=(select id from m) where id=$1`, [ids.project, ids.root, mission, ids.agents.director]);
    await stored(db, "update public.work_projects set status='blocked',detail=$2 where id=$1", [ids.project, STOP]);
    await stored(db, `insert into public.project_events(project_id,event,data) values($1,'block',jsonb_build_object('detail',$2::text))`, [ids.project, STOP]);
    assert.equal((await resume(db, ids.project)).waiting, true, 'the pause of the stop comes first');
    await elapse(db, ids.project, 6);
    await resume(db, ids.project); assert.equal((await project(db, ids.project)).status, 'running');
    for (let i = 0; i < 3 && !(await run(db, mission)).outcome; i++) await tick(db);
    assert.equal((await run(db, mission)).outcome.reason, 'plan_refused'); assert.equal((await project(db, ids.project)).active_mission_id, null);
    assert.equal((await tick(db)).action, 'lifecycle', 'the project worker starts the next version');
  }
});

// Analyses that the Project Director orders from its workers, given in one session of its own; they wait then.
async function order(db, ids, ...workers) {
  const root = await node(db, ids.root);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  assert.equal((await tick(db)).schedule.nodeId, ids.root);
  await decide(db, workers.map(nodeId => ({action: 'assign', nodeId, capability: 'analysis', smart: {objective: 'Compare the plan with the rules', deliverable: 'One comparison', instruction: 'Compare the plan with every rule.',
    parentObjective: root.objective, capability: 'analysis', acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}], inventory: [{item: 'The rules', contextChars: 1000}],
    estimate: {basis: 'declared_inventory', rationale: 'One comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 600}, paths: [], tokens: 20000, maxAssignments: 1, deadline: new Date(Date.now() + 2 * 3600e3).toISOString()}})));
  for (let i = 0; i < 3 && (await project(db, ids.project)).active_mission_id; i++) await tick(db);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  return scalar(db, "select id from public.project_organization_work where project_id=$1 and node_id=$2 and status='queued'", [ids.project, workers.at(-1)]);
}
const orders = async (db, ids) => (await db.query('select w.node_id,w.status,m.status mission,m.detail from public.project_organization_work w left join public.agent_missions m on m.id=w.mission_id where w.project_id=$1 order by w.created_at,w.id', [ids.project])).rows;

test('work that a manager had ordered runs before the next step of the plan, and the open decisions of the managers follow', async () => {
  const {db, ids} = await scenario(); assert.ok(await order(db, ids, ids.reviewer));
  const mission = await ended(db, ids, {jobs: REFUSED()});
  assert.deepEqual((await tick(db)).schedule, {handled: true}, 'the run of the refused plan ends first');
  assert.equal((await tick(db)).schedule.nodeId, ids.reviewer, 'then the order starts; its manager is not asked');
  await completeJob(db, await claimAssignment(db), {text: 'Every rule is met.'}); await tick(db);
  assert.deepEqual((await orders(db, ids)).map(w => [w.node_id, w.status]), [[ids.reviewer, 'completed']]);
  assert.equal((await tick(db)).action, 'lifecycle', 'the project worker starts the next version');
  assert.equal((await node(db, ids.root)).decision_needed, true);
  const p = await start(db, ids, await jobId(db, mission, 'revision')); assert.ok(p.active_mission_id);
  assert.equal((await tick(db)).schedule.nodeId, ids.root, 'the writer needs a contract, so its manager is asked now');
  await decide(db, [{action: 'ready'}]);
  assert.equal((await project(db, ids.project)).status, 'running');
});

test('after a failed order what else its lead had ordered waits for its next decision, and the plan goes on without it', async () => {
  for (const [decided, older] of [[false, false], [true, false], [false, true]]) {
    const {db, ids} = await scenario();
    if (older) await order(db, ids, ids.reviewer); // in an earlier decision; the newer one comes first
    assert.ok(await order(db, ids, ids.developer, ...(older ? [] : [ids.reviewer])));
    await stored(db, 'update public.project_organization_nodes set decision_needed=false where id=$1', [ids.root]);
    assert.equal((await tick(db)).schedule.nodeId, ids.developer);
    const claim = await claimAssignment(db); await failJob(db, claim.job.id, claim.mission.id, 'No provider answered.');
    // The refused plan is the active mission again when the scheduler has not looked at the failed order yet.
    const mission = await ended(db, ids, {jobs: REFUSED()});
    assert.deepEqual((await tick(db)).schedule, {handled: true}, 'the run of the refused plan ends');
    assert.deepEqual((await orders(db, ids)).map(w => [w.node_id, w.status]).sort((a, b) => a[1] < b[1] ? -1 : 1), [[ids.developer, 'blocked'], [ids.reviewer, 'queued']]);
    assert.equal((await node(db, ids.root)).decision_needed, true, 'the Project Director has yet to decide what follows');
    if (decided) {
      // It has decided, and it left the order as it is: then the order runs before the plan goes on.
      await stored(db, 'update public.project_organization_nodes set decision_needed=false where id=$1', [ids.root]);
      assert.equal((await tick(db)).schedule.nodeId, ids.reviewer); continue;
    }
    assert.equal((await tick(db)).action, 'lifecycle', 'the project worker starts the next version');
    await start(db, ids, await jobId(db, mission, 'revision'));
    assert.equal((await tick(db)).schedule.nodeId, ids.root, 'the Project Director decides about its order while the plan is written');
  }
});

test('the owner resumes a project whose plan was stopped or ran out of time in the pause, and ends a pause between two versions', async () => {
  const expired = /This milestone is blocked or expired\. Explain the blocker/, open = [written('compose', 1), ['review', 'review', 'queued', null, ['compose']]];
  for (const [what, status, change] of [['the time passed while the project was paused', 'running', "update public.agent_missions set deadline=now()-interval '1 minute' where id=$1"], ['the owner stopped the plan', 'stopped', null]]) for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered}), mission = await ended(db, ids, {status, jobs: open});
    if (change) await stored(db, change, [mission]);
    await stored(db, "update public.work_projects set status=$2 where id=$1", [ids.project, change ? 'paused' : 'blocked']);
    await elapse(db, ids.project, 600); assert.equal(await resume(db, ids.project), null, what + ': nothing resumes it but the owner');
    if (!covered) { await assert.rejects(says(db, ids, 'resume'), expired, what); continue; }
    await says(db, ids, 'resume');
    const p = await project(db, ids.project), {outcome} = await run(db, mission);
    assert.deepEqual([p.status, p.active_mission_id, outcome.superseded, outcome.reason], ['running', null, true, 'plan_interrupted'], what);
    assert.equal(await scalar(db, 'select status s from public.agent_missions where id=$1', [mission]), 'stopped');
    assert.equal((await tick(db)).action, 'lifecycle', what + ': the project worker starts the next version');
    assert.ok((await start(db, ids, await jobId(db, mission, 'compose'))).active_mission_id);
  }
  // A question that only the owner can answer is answered, not resumed.
  const asked = await scenario(); await ended(asked.db, asked.ids, {jobs: [written('compose', 1), judged('review', question)]});
  await stored(asked.db, "update public.work_projects set status='blocked' where id=$1", [asked.ids.project]);
  await assert.rejects(says(asked.db, asked.ids, 'resume'), expired);

  const {db, ids} = await scenario();
  for (let round = 1; round <= 3; round++) { await ended(db, ids, {jobs: REFUSED(2 * round - 1)}); await tick(db); }
  assert.deepEqual((await tick(db)).schedule, {handled: true}, 'the pause after the third refusal');
  await says(db, ids, 'resume');
  assert.equal((await tick(db)).action, 'lifecycle', 'the resume of the owner ends it');
  const other = await scenario({covered: false});
  await assert.rejects(says(other.db, other.ids, 'resume'), /Project action is unavailable or approval is stale/, 'another running project keeps its rule');
});

test('an order that waits runs before the approved plan is saved, because it was given without that approval and could not start any more', async () => {
  for (const dependent of [false, true]) {
    const {db, ids} = await scenario(); await order(db, ids, ids.reviewer); await order(db, ids, ids.developer);
    // One whose turn cannot come yet, because its worker waits for another one's accepted work, does not hold the plan.
    if (dependent) await stored(db, 'insert into public.project_organization_dependencies(project_id,node_id,depends_on) values($1,$2,$3)', [ids.project, ids.developer, ids.reviewer]);
    const mission = await ended(db, ids, {status: 'completed', jobs: [written('compose', 1), judged('review', {verdict: 'pass', checks: []})]}), started = [];
    let turn;
    for (let i = 0; i < 6 && (turn = await tick(db)).action !== 'lifecycle'; i++) if (turn.schedule?.nodeId) { started.push(turn.schedule.nodeId); await completeJob(db, await claimAssignment(db), {text: 'Done.'}); }
    assert.equal(turn.action, 'lifecycle', 'the project worker saves the approved plan');
    assert.equal((await project(db, ids.project)).active_mission_id, mission);
    assert.deepEqual(started, dependent ? [ids.reviewer] : [ids.developer, ids.reviewer], 'the newest decision of the Project Director first');
    assert.deepEqual((await orders(db, ids)).map(w => w.status), ['completed', dependent ? 'queued' : 'completed']);
  }
});

test('an order that may not start any more ends for a covered project, and its manager decides anew', async () => {
  for (const covered of [true, false]) {
    const {db, ids} = await scenario({covered}); await order(db, ids, ids.reviewer);
    await stored(db, 'update public.project_organization_nodes set decision_needed=false where id=$1', [ids.root]);
    assert.equal((await tick(db)).schedule.nodeId, ids.reviewer);
    // The worker's definition changed after the order was given.
    await stored(db, 'update public.managed_agents set version=version+1 where id=$1', [ids.agents.reviewer]);
    assert.equal(await claimAssignment(db), null);
    assert.equal((await events(db, ids.project, 'assignment_returned_to_manager')).length, 1);
    await tick(db);
    const [given] = await orders(db, ids), p = await project(db, ids.project);
    if (!covered) { assert.deepEqual([given.status, given.mission, Boolean(p.active_mission_id)], ['running', 'running', true], 'every other project keeps its rule'); continue; }
    assert.deepEqual([given.status, given.mission, given.detail, p.active_mission_id, p.status], ['blocked', 'blocked', 'This order may not start any more: SMART authority changed or expired', null, 'running']);
    assert.equal((await tick(db)).schedule.nodeId, ids.root);
    await decide(db, [{action: 'ready'}]);
  }
});
