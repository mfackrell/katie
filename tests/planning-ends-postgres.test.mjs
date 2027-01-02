import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startWholeSchema} from './helpers/whole-schema.mjs';
import {seed, stored, one, scalar, project, tick, claimAssignment} from './helpers/negative-outcomes-lifecycle.mjs';

// The planning of a covered project ends, on the database as production has it, every migration applied: two corrections
// that do not settle the plan stop it with what is still open, whatever mission, attempt or restart they belong to.
// The course of a recorded project (tests/fixtures/repeated-plans.json) is replayed on it. Synthetic identifiers only.
const recorded = JSON.parse(readFileSync(new URL('./fixtures/repeated-plans.json', import.meta.url), 'utf8'));
let whole;
before(async () => { whole = await startWholeSchema(); }, {timeout: 600000});
after(async () => { await whole?.stop(); });

async function planning(db, more = {}) {
  const ids = await seed(db, {shape: 'direct', covered: true, state: null, ...more});
  await stored(db, 'insert into public.chats(id,actor_id) select chat_id,actor_id from public.work_projects where id=$1 on conflict do nothing', [ids.project]);
  for (const table of ['project_runs', 'project_organization_decisions']) await stored(db, `delete from public.${table} where project_id=$1`, [ids.project]);
  await stored(db, 'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)', [ids.project]);
  await stored(db, 'delete from public.project_work_packages where project_id=$1', [ids.project]);
  await stored(db, `update public.work_projects set phase='specification',spec=null,approval_hash=null,approved_hash=null,baseline_sha=null,verified_sha=null,preview=null,milestone_index=0,
    status='running',active_mission_id=null,impediment=null where id=$1`, [ids.project]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=false where project_id=$1', [ids.project]);
  return ids;
}
// A plan mission as it ended. jobs: {role, status, attempts, result, of}; corrects: it starts from a saved version.
async function ended(db, ids, {jobs, corrects = false, status = 'blocked', detail = 'Ended'}) {
  const mission = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, `insert into public.agent_missions(id,objective,team,status,detail,token_allowance,deadline,project_id,project_kind,project_evidence,created_at)
    select $1,'Write the plan.',jsonb_agg(to_jsonb(a)),$2,$3,120000,now()+interval '1 hour',$4,'specification',$5,clock_timestamp() from public.managed_agents a where a.id=any($6::uuid[])`,
  [mission, status, detail, ids.project, JSON.stringify(corrects ? {savedSpecificationCheckpoint: {status: 'revise'}} : {}), [ids.agents.developer, ids.agents.reviewer]]);
  const keys = {compose: 'compose', revise: 'revision'}; let reviews = 0;
  for (const [place, {role, status: state = 'completed', attempts = 1, result}] of jobs.entries()) {
    const key = role === 'review' ? (reviews++ ? 'review_again' : 'review') : keys[role];
    await stored(db, `insert into public.mission_assignments(mission_id,job_key,role,agent_id,instruction,status,attempts,result,dependencies,created_at,updated_at)
      values($1,$2,$3,$4,'Work.',$5,$6,$7,$8,clock_timestamp(),clock_timestamp()+$9*interval '1 millisecond')`,
    [mission, key, role, role === 'review' ? ids.agents.reviewer : ids.agents.developer, state, attempts, JSON.stringify(result ?? {}), key === 'compose' ? [] : [{review: 'compose', revision: 'review', review_again: 'revision'}[key]], place]);
  }
  await stored(db, `insert into public.project_runs(project_id,mission_id,kind,ordinal,milestone_index,binding)
    select $1,$2,'specification',coalesce(max(ordinal),0)+1,0,'{}' from public.project_runs where project_id=$1`, [ids.project, mission]);
  await stored(db, 'update public.work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  return mission;
}
// The pass of the scheduler that ends the version of a plan.
async function pass(db, ids, invalid = null) {
  const lease = await scalar(db, 'select gen_random_uuid() l');
  await stored(db, "update public.work_projects set lease=$2,lease_until=now()+interval '5 minutes' where id=$1", [ids.project, lease]);
  assert.equal(await scalar(db, 'select public.project_org_revise_plan($1,$2,$3) r', [ids.project, lease, invalid]), true);
  return project(db, ids.project);
}
const refused = (...open) => ({verdict: 'revise', findings: open, checks: open.map((evidence, i) => ({id: 'criterion:' + (i + 1), passed: false, evidence}))});
const form = detail => ({specificationValidationFeedback: detail, detail});
const corrections = (db, ids) => scalar(db, 'select public.project_org_plan_corrections($1) c', [ids.project]);
const says = (db, ids, action, text = null) => scalar(db, 'select public.control_work_project(id,actor_id,chat_id,$2,$3) r from public.work_projects where id=$1', [ids.project, action, text]);
const goOn = (db, ids) => scalar(db, 'select public.project_retry_held_failure(id,actor_id,chat_id) r from public.work_projects where id=$1', [ids.project]);
const told = (db, p, text) => db.query('select content from public.messages where chat_id=$1', [p.chat_id]).then(r => r.rows.filter(m => m.content.includes(text)).length);
// Nothing but the owner takes it up.
async function still(db, ids) {
  await stored(db, "update public.work_projects set updated_at=now()-interval '2 days' where id=$1", [ids.project]);
  for (const recovery of ['claim_work_project()', 'project_standing_resume_due()', 'discover_recovery_cases()']) await scalar(db, `select public.${recovery} r`);
  assert.equal(await scalar(db, 'select public.project_standing_resume($1) r', [ids.project]), null);
  const p = await project(db, ids.project);
  assert.deepEqual([p.status, p.active_mission_id], ['blocked', null]);
}

test('the recorded course of a plan that never came out right ends after its first mission, and its owner is told what is open', async () => {
  const db = await whole.fresh(), ids = await planning(db);
  let at = 0, p;
  for (const version of recorded.missions) { await ended(db, ids, version); p = await pass(db, ids); at++; if (p.status === 'blocked') break; }
  assert.equal(at, 1, 'of ' + recorded.missions.length + ' recorded missions');
  const calls = list => list.reduce((sum, m) => sum + m.calls, 0);
  assert.deepEqual([calls(recorded.missions.slice(0, at)), calls(recorded.missions)], [10, 107]);
  assert.match(p.detail, /^Stopped: two corrections did not settle the plan of this project\.\n\nStill open:\n- /);
  assert.ok(p.detail.includes(recorded.missions[0].jobs[0].result.specificationValidationFeedback.slice(0, 80)), 'in the words of the check that refused it');
  assert.match(p.detail, /every version of the plan included/);
  assert.equal(await told(db, p, 'two corrections did not settle'), 1);
  await still(db, ids);
});

test('a refused correction is one, in whatever mission it was written; the second ends the planning with its open points', async () => {
  const db = await whole.fresh(), ids = await planning(db);
  await ended(db, ids, {jobs: [{role: 'compose'}, {role: 'review', result: refused('The draw is missing.')}, {role: 'revise'}, {role: 'review', result: refused('The draw has no text.')}]});
  let p = await pass(db, ids);
  assert.deepEqual([p.status, p.active_mission_id, await corrections(db, ids)], ['running', null, {failed: 1, allowed: 2}], 'the first version is none');
  assert.match(p.detail, /corrected with them now/);
  const second = await ended(db, ids, {corrects: true, jobs: [{role: 'compose'}, {role: 'review', result: refused('The draw has no text.', 'The restart keeps the old board.')}]});
  p = await pass(db, ids);
  assert.equal(p.status, 'blocked');
  assert.match(p.detail, /Still open:\n- The draw has no text\.\n- The restart keeps the old board\.\n/, 'each point once');
  assert.deepEqual(p.impediment.plan, {failed: 2, allowed: 2, missionId: second, reason: 'plan_refused'});
  await still(db, ids);

  // One word for one further correction: another mission does not start the count again.
  assert.equal((await goOn(db, ids)).status, 'running');
  assert.deepEqual([(await project(db, ids.project)).impediment, await corrections(db, ids)], [null, {failed: 2, allowed: 3}]);
  await ended(db, ids, {corrects: true, jobs: [{role: 'compose'}, {role: 'review', result: refused('The restart keeps the old board.')}]});
  p = await pass(db, ids);
  assert.deepEqual([p.status, await corrections(db, ids)], ['blocked', {failed: 3, allowed: 3}]);

  // What the owner says about the project is new: the plan is corrected with it, and counted from there.
  await says(db, ids, 'amend', 'A restart empties the board.');
  p = await project(db, ids.project);
  assert.equal(p.status, 'running');
  assert.deepEqual(await corrections(db, ids), {failed: 0, allowed: 2});
});

test('an attempt at the form of a plan is a correction of it, and a plan whose review passed without a valid form counts as well', async () => {
  const db = await whole.fresh(), ids = await planning(db);
  await ended(db, ids, {jobs: [{role: 'compose', status: 'failed', attempts: 2, result: form('Scenario 3 has no start.')}]});
  assert.equal((await pass(db, ids)).status, 'running');
  assert.deepEqual(await corrections(db, ids), {failed: 1, allowed: 2});
  // A provider that did not answer, or a lost worker, used an attempt as well; only the refused answers count.
  await ended(db, ids, {jobs: [{role: 'compose', status: 'failed', attempts: 3, result: {...form('Scenario 3 has no start.'), refusedForms: 1, detail: 'Provider unavailable'}}]});
  assert.equal((await pass(db, ids)).status, 'running');
  assert.deepEqual(await corrections(db, ids), {failed: 1, allowed: 2});
  await ended(db, ids, {corrects: true, status: 'completed', jobs: [{role: 'compose'}, {role: 'review', result: {verdict: 'pass', checks: []}}]});
  const p = await pass(db, ids, 'The plan names a path outside its area');
  assert.equal(p.status, 'blocked');
  assert.match(p.detail, /Still open:\n- The plan names a path outside its area/);
});

test('work on the plan that is interrupted in the same way twice stops, and another interruption between is no repetition', async () => {
  const lost = detail => ({jobs: [{role: 'compose'}, {role: 'review', status: 'failed', result: {detail}}]});
  const db = await whole.fresh(), ids = await planning(db);
  await ended(db, ids, lost('Provider unavailable, request 5a1b2c3d4e'));
  let p = await pass(db, ids);
  assert.match(p.detail, /continues from the saved state after a pause of 5 minutes/);
  const waits = await scalar(db, "select round(extract(epoch from (outcome->>'nextPlanAt')::timestamptz-clock_timestamp())/60)::int from public.project_runs where project_id=$1 order by ordinal desc limit 1", [ids.project]);
  assert.equal(waits, 5);
  await ended(db, ids, lost('Provider unavailable, request 99f8e7d6c5'));
  p = await pass(db, ids);
  assert.equal(p.status, 'blocked');
  assert.match(p.detail, /^Stopped: the work on the plan of this project was interrupted twice in the same way: Provider unavailable/);
  assert.deepEqual((await corrections(db, ids)).failed, 0, 'an interruption is no correction');
  await still(db, ids);
  assert.equal((await goOn(db, ids)).status, 'running');
  await ended(db, ids, lost('Provider unavailable, request 11aa22bb33'));
  assert.equal((await pass(db, ids)).status, 'blocked', 'the continue was good for one attempt');
  assert.deepEqual(await corrections(db, ids), {failed: 0, allowed: 2}, 'and for no further correction');

  const other = await planning(db, {});
  for (const [i, detail] of ['Provider unavailable', 'The execution window ended', 'The database was not reachable'].entries()) { await ended(db, other, lost(detail)); p = await pass(db, other); assert.equal(p.status, i < 2 ? 'running' : 'blocked', detail); }
  assert.match(p.detail, /three times in a row/);
  // Progress between two interruptions: they do not follow each other.
  const third = await planning(db, {});
  await ended(db, third, lost('Provider unavailable')); await pass(db, third);
  await ended(db, third, {jobs: [{role: 'compose'}, {role: 'review', result: refused('The draw is missing.')}]}); await pass(db, third);
  await ended(db, third, lost('Provider unavailable'));
  assert.equal((await pass(db, third)).status, 'running');
});

test('a phase with nothing open is answered without a model; an exception of a worker still goes to its Director', async () => {
  const db = await whole.fresh(), ids = await planning(db), answer = () => scalar(db, 'select public.project_org_application_commands($1,null) c', [ids.root]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.root]);
  await stored(db, 'delete from public.project_organization_work where project_id=$1', [ids.project]);
  for (const phase of ['research', 'specification']) { await stored(db, 'update public.work_projects set phase=$2 where id=$1', [ids.project, phase]); assert.deepEqual((await answer())?.at(-1), {action: 'ready'}, phase); }
  await stored(db, `insert into public.project_organization_exceptions(project_id,owner_id,origin_id,reason,status,detail)
    values($1,$2,$3,'dependency','open','The worker cannot read the source.')`, [ids.project, ids.root, ids.developer]);
  assert.equal(await answer(), null);
  await stored(db, 'delete from public.project_organization_exceptions where project_id=$1', [ids.project]);
  await stored(db, "update public.work_projects set phase='development' where id=$1", [ids.project]);
  assert.equal(await answer(), null, 'who builds what is decided by the Director');
});

test('the plan keeps its writer and its reviewer over every mission of the project, and a development report shares neither', async () => {
  const db = await whole.fresh(), ids = await planning(db), call = (job, model, minute) => stored(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status,created_at,provider_receipt)
    values(gen_random_uuid(),$1,gen_random_uuid(),$2,10,5,'completed',now()+$3*interval '1 minute','{"version":1,"receipt":{"operation":"execution","responseStatus":"completed"}}')`, [job, model, minute]);
  const jobs = async mission => Object.fromEntries((await db.query('select job_key,id from public.mission_assignments where mission_id=$1', [mission])).rows.map(r => [r.job_key, r.id]));
  const kept = job => scalar(db, 'select public.mission_model_selection($1) m', [job]);
  const first = await jobs(await ended(db, ids, {jobs: [{role: 'compose'}, {role: 'review'}]}));
  await call(first.compose, 'openai:writer', 1); await call(first.review, 'anthropic:reviewer', 2);
  const next = await jobs(await ended(db, ids, {corrects: true, jobs: [{role: 'compose', status: 'queued', attempts: 0}, {role: 'review', status: 'queued', attempts: 0}]}));
  assert.deepEqual([await kept(next.compose), await kept(next.review)], ['openai:writer', 'anthropic:reviewer']);
  const report = await ended(db, ids, {jobs: [{role: 'compose', status: 'queued', attempts: 0}]});
  await stored(db, "update public.agent_missions set project_kind='development' where id=$1", [report]);
  assert.equal(await kept((await jobs(report)).compose), null);
  const rival = await planning(db, {}), elsewhere = await jobs(await ended(db, rival, {jobs: [{role: 'compose', status: 'queued', attempts: 0}]}));
  assert.equal(await kept(elsewhere.compose), null, 'another project chooses for itself');
});

test('from a new project to its reviewed plan no model is asked to manage: each step is research, writing or review', async () => {
  const db = await whole.fresh(), ids = await planning(db);
  for (const statement of ['delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)', 'delete from public.project_worker_contracts where project_id=$1',
    'delete from public.project_organization_plans where node_id in (select id from public.project_organization_nodes where project_id=$1)', 'delete from public.project_organization_assignments where node_id in (select id from public.project_organization_nodes where project_id=$1)',
    'delete from public.agent_missions where project_id=$1', 'delete from public.project_organization_nodes where project_id=$1 and parent_id is not null',
    'update public.project_organization_nodes set decision_needed=true where project_id=$1', "update public.work_projects set phase='research',cycles=0 where id=$1"]) await stored(db, statement, [ids.project]);
  await stored(db, `update public.managed_agents set config=config||'{"research":true}' where id=$1`, [ids.agents.reviewer]);
  const steps = [], pass = {verdict: 'pass', checks: [], findings: []}, answers = {
    plan: claim => { // what lib/missions/worker.ts makes of the team, without a model
      const team = claim.mission.team, researcher = team.find(a => a.config.research && !a.config.development) ?? team.find(a => a.config.research), other = team.find(a => a.id !== researcher.id);
      return [{}, [{key: 'report', role: 'work', agent_id: researcher.id, instruction: 'Research it.', dependencies: [], payload: {capability: 'research'}},
        {key: 'compose', role: 'compose', agent_id: researcher.id, instruction: 'Deliver it.', dependencies: ['report'], payload: {composedFrom: 'report'}},
        {key: 'review', role: 'review', agent_id: other.id, instruction: 'Verify it.', dependencies: ['compose']}]];
    }, work: () => [{text: 'The findings.'}, []], compose: () => [{text: 'The findings.'}, []], review: () => [pass, [], 'completed', 'The findings.']};
  for (let turn = 0; turn < 40 && steps.at(-1) !== 'specification review'; turn++) {
    await stored(db, "update public.work_projects set updated_at=now()-interval '1 day' where id=$1", [ids.project]);
    const turned = await tick(db), p = await project(db, ids.project);
    assert.equal(p.status, 'running', p.detail);
    if (turned.action === 'lifecycle' && !p.active_mission_id) {
      const claim = await scalar(db, 'select public.claim_work_project() c');
      await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'child', JSON.stringify({kind: p.phase, objective: 'Do the ' + p.phase + ' in at most 700 words.', evidence: p.phase === 'specification' ? {planRevision: true} : {}})]);
    }
    const mission = p.active_mission_id && await one(db, 'select * from public.agent_missions where id=$1', [p.active_mission_id]);
    if (mission?.status === 'completed' && mission.project_kind === p.phase && p.phase === 'research' && turned.action === 'lifecycle') {
      const claim = await scalar(db, 'select public.claim_work_project() c');
      await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'advance', JSON.stringify({result: mission.result, reviewedMissionId: mission.id})]);
    }
    const claim = await claimAssignment(db);
    if (!claim) continue;
    steps.push(claim.mission.project_kind + ' ' + claim.job.role);
    assert.notEqual(claim.mission.project_kind, 'management', JSON.stringify(steps));
    const [result, children, end = null, final = null] = answers[claim.job.role](claim);
    assert.equal(await scalar(db, "select public.commit_mission_work($1,$2,$3,$4,'completed',$5,$6) ok", [claim.job.id, claim.job.lease, JSON.stringify(result), JSON.stringify(children), end, final]), true);
  }
  assert.deepEqual(steps, ['research plan', 'research work', 'research compose', 'research review', 'specification compose', 'specification review']);
  const managed = await one(db, "select count(*)::int sessions,sum(calls+routing_calls)::int calls from public.agent_missions where project_id=$1 and project_kind='management'", [ids.project]);
  assert.ok(managed.sessions > 0); assert.equal(managed.calls, 0);
});
