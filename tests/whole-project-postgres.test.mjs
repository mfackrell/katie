import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {startWholeSchema} from './helpers/whole-schema.mjs';
import {seed, stored, decide, claimAssignment, one, scalar, project, events} from './helpers/negative-outcomes-lifecycle.mjs';
import {order, smart, commit, READY, add, agentLike} from './helpers/covered-project.mjs';

// Whole projects on the database as production has it, every migration applied: one Project Director, its workers and an
// independent reviewer, several milestones, two projects at once, an interruption and a defect on the way. The scheduler,
// the decisions, the contracts and the lifecycle are the real ones; what a model, GitHub or a browser answers is given.
let whole;
before(async () => { whole = await startWholeSchema(); }, {timeout: 600000});
after(async () => { await whole?.stop(); });

// An approved project before its first package: the Director, two developers with an area each, and a reviewer.
async function approved(db, {milestones = 1, covered = false} = {}) {
  const ids = await seed(db, {shape: 'direct', covered, state: null}), agent = await agentLike(db, ids.agents.developer, {name: 'Interface developer'});
  ids.interface = await add(db, ids, 'Interface developer', ['development', 'analysis', 'research', 'repository_review'], agent);
  for (const statement of [
    'insert into public.chats(id,actor_id) select chat_id,actor_id from public.work_projects where id=$1',
    'delete from public.project_worker_admissions where contract_id in (select id from public.project_worker_contracts where project_id=$1)',
    'delete from public.project_worker_contracts where project_id=$1', 'delete from public.project_runs where project_id=$1',
    'delete from public.project_work_package_attempts where package_id in (select id from public.project_work_packages where project_id=$1)',
    'delete from public.project_work_packages where project_id=$1', 'delete from public.project_organization_decisions where project_id=$1',
    `update public.work_projects set phase='development',verified_sha=null,preview=null,milestone_index=0,cycles=0,active_mission_id=null where id=$1`,
    `update public.project_organization_nodes set decision_needed=parent_id is null,token_limit=case when parent_id is null then 30000000 else 6000000 end where project_id=$1`,
    `insert into public.project_organization_scope_grants(node_id,parent_id,scope_hash,paths) select n.id,n.parent_id,p.approved_hash,array['app/demo/']
      from public.work_projects p join public.project_organization_nodes n on n.project_id=p.id and 'development'=any(n.tools) where p.id=$1`,
  ]) await stored(db, statement, [ids.project]);
  await stored(db, `update public.work_projects set spec=jsonb_set(spec,'{milestones}',(select jsonb_agg(spec->'milestones'->0||jsonb_build_object('title','Milestone '||i))
    from generate_series(1,$2::int) i)) where id=$1`, [ids.project, milestones]);
  return ids;
}
// The worker takes this project: the one that waited longest.
async function take(db, ids) {
  await stored(db, "update public.work_projects set lease=null,lease_until=null,updated_at=now()-interval '1 day' where id=$1", [ids.project]);
  const claim = await scalar(db, 'select public.claim_work_project() c');
  assert.equal(claim?.id, ids.project);
  return claim;
}
const finish = async (db, ids, action, data = {}) => scalar(db, 'select public.finish_work_project($1,$2,$3,$4) ok', [ids.project, (await take(db, ids)).lease, action, JSON.stringify(data)]);
async function schedule(db, ids) {
  const claim = await take(db, ids), answer = await scalar(db, 'select public.project_org_schedule($1,$2) r', [claim.id, claim.lease]);
  if (answer && !answer.handled) await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, answer.blocked ? 'block' : 'wait', {detail: answer.blocked ?? answer.detail ?? 'Management decides.'}]);
  return answer;
}
// The passes of the scheduler until someone has to act: its answer, or null when the project's own work is due.
async function settle(db, ids) { for (let pass = 0; pass < 5; pass++) { const answer = await schedule(db, ids); if (!answer?.handled) return answer; } throw Error('The scheduler does not settle'); }
const packageAt = (db, ids, index) => one(db, 'select * from public.project_work_packages where project_id=$1 and milestone_index=$2', [ids.project, index]);
const commission = (ids, index) => {
  const {tasks, ...rest} = order(ids), developer = index % 2 ? ids.interface : ids.developer;
  return [{...rest, workerId: developer, writerId: developer, milestoneIndex: index, objective: 'Implement milestone ' + (index + 1),
    tasks: Object.fromEntries(Object.entries(tasks).map(([role, task]) => [role, {...task, tokens: 200000}]))}, READY];
};
// One attempt of the package of the current milestone, up to its independent review.
async function attempt(db, ids, head) {
  assert.equal(await finish(db, ids, 'child', {kind: 'development', objective: 'Build the current milestone.'}), true);
  const mission = await one(db, "select * from public.agent_missions where project_id=$1 and project_kind='development' order by created_at desc,id limit 1", [ids.project]);
  const {binding} = await one(db, 'select binding from public.project_runs where mission_id=$1', [mission.id]);
  const job = await one(db, "select * from public.mission_assignments where mission_id=$1 and role='development'", [mission.id]);
  const files = [{path: 'app/demo/page.tsx'}], verification = {testedHeadSha: head, reviewedHeadSha: head, observedHeadSha: head, changedFiles: files,
    packageDelta: {baseSha: binding.baseSha, headSha: head, changedFiles: files}, projectAcceptance: {version: 1, projectId: ids.project, contractHash: binding.contractHash, headSha: head, passed: true,
      checks: binding.contract.scenarios.map(s => ({name: s.name, passed: true}))}};
  await stored(db, "update public.mission_assignments set status='completed',result=$2 where id=$1", [job.id, JSON.stringify({output: 'Coded', verification})]);
  await stored(db, "update public.mission_assignments set status='completed',result=$2 where mission_id=$1 and role<>'development'", [mission.id, JSON.stringify({output: 'Reviewed', verdict: 'pass', head})]);
  await db.query("update public.agent_missions set status='completed',result='Reviewed' where id=$1", [mission.id]);
  return {mission, job, binding, verification, head};
}
const accept = (pkg, done) => ({action: 'evaluate_package', packageId: pkg.id, assignmentId: done.job.id, accepted: true,
  checks: pkg.contract.acceptance.map(criterion => ({criterion, passed: true, assignmentId: done.job.id, evaluation: 'Observed on ' + done.head}))});
const asked = async (db, ids) => { const answer = await settle(db, ids); assert.equal(answer?.nodeId, ids.root, 'the Director decides: ' + JSON.stringify(answer)); };
async function milestone(db, ids, index, head) {
  await asked(db, ids);
  await decide(db, commission(ids, index));
  assert.equal(await settle(db, ids), null, 'the coding is due, nothing else');
  const done = await attempt(db, ids, head), pkg = await packageAt(db, ids, index);
  await asked(db, ids);
  await decide(db, [accept(pkg, done)]);
  assert.equal(await finish(db, ids, 'advance', {head, taskId: done.job.id, verification: done.verification, summary: 'Reviewed'}), true);
  return done;
}
// A worker process is gone: its lease runs out.
const lost = db => stored(db, "update public.mission_assignments set lease_until=now()-interval '1 minute' where status='running'");
// From the verified head to the end: the preview, its acceptance, the final assessment by independent QA, and the Director's closure.
async function completed(db, ids, done) {
  const {contract, contractHash} = done.binding, preview = {url: 'https://demo.example.test/demo', headSha: done.head, deploymentId: 5, statusId: 6, provider: 'vercel', immutable: true};
  assert.equal(await finish(db, ids, 'preview', preview), true);
  const browser = {version: 1, projectId: ids.project, contractHash, ...preview, checkedAt: new Date().toISOString(), passed: true, checks: contract.scenarios.map(s => ({name: s.name, passed: true}))};
  assert.equal(await finish(db, ids, 'browser', browser), true);
  const p = await project(db, ids.project);
  assert.equal(p.phase, 'assessment');
  const outcome = await scalar(db, 'select outcome from public.project_runs where mission_id=$1', [done.mission.id]);
  assert.equal(await finish(db, ids, 'child', {kind: 'assessment', objective: 'Assess every approved requirement.', evidence: {approvedScopeHash: p.approved_hash, approvedFinalContract: contract, preview: p.preview, finalIntegratedEvidence: outcome}}), true);
  // Independent QA assesses the whole; the Director gives every job of it its contract where the application does not.
  const verdict = {verdict: 'pass', checks: ['requirement:assigned-outcome', 'criterion:1', 'criterion:2', 'overall-objective', 'factual-support', 'prior-findings'].map(id => ({id, passed: true, evidence: 'Seen on the preview'}))}, mission = (await project(db, ids.project)).active_mission_id;
  const open = async () => (await db.query("select id,role from public.mission_assignments where mission_id=$1 and status in ('queued','awaiting_approval') order by created_at,job_key", [mission])).rows;
  for (let step = 0; step < 12 && (await project(db, ids.project)).status === 'running'; step++) {
    const answer = await settle(db, ids);
    if (answer?.nodeId) {
      const jobs = await open(), nodes = (await db.query(`select n.id,n.acceptance,(select j.id from public.project_organization_assignments a join public.mission_assignments j on j.id=a.assignment_id
        where a.node_id=n.id and j.status='completed' order by j.updated_at desc,(j.mission_id=$2) desc limit 1) work from public.project_organization_nodes n where parent_id=$1 and status='active'`, [ids.root, mission])).rows;
      await decide(db, jobs.length ? jobs.map(job => ({action: 'authorize_assignment', assignmentId: job.id, smart: {...smart('analysis'), objective: 'The ' + job.role + ' of the assessment', tokens: 200000}}))
        : nodes.some(n => n.work) ? nodes.filter(n => n.work).map(n => ({action: 'certify', nodeId: n.id, assignmentId: n.work, checks: n.acceptance.map(criterion => ({criterion, passed: true, assignmentId: n.work, evaluation: 'Observed'}))}))
        : [{action: 'close'}]);
      continue;
    }
    const claim = await claimAssignment(db);
    if (claim) {
      assert.equal(claim.mission.id, mission);
      const {role} = claim.job;
      await commit(db, claim, role === 'review' ? verdict : {text: 'The assessment'}, role === 'plan' ? [{key: 'compose', role: 'compose', agent: ids.agents.developer, instruction: 'Write the assessment.', after: 'plan'},
        {key: 'review', role: 'review', agent: ids.agents.reviewer, instruction: 'Review it independently.', after: 'compose'}] : []);
      if (role === 'review') await db.query("update public.agent_missions set status='completed',result='The assessment' where id=$1", [mission]);
      continue;
    }
    await finish(db, ids, 'complete', {result: 'The assessment', preview, verified_head: done.head, reviewedMissionId: mission, receipt: {version: 1, projectId: ids.project, taskId: done.job.id, developmentMissionId: done.mission.id,
      assessmentMissionId: mission, verifiedSha: done.head, approvedScopeHash: p.approved_hash, finalContractHash: contractHash, browserAcceptance: p.preview.browserAcceptance}});
  }
  const end = await project(db, ids.project);
  assert.equal(end.status, 'completed', end.detail);
  // Complete is the end: nothing claims it, resumes it or gives it more work.
  const missions = () => scalar(db, 'select count(*)::int from public.agent_missions where project_id=$1', [ids.project]), before = await missions();
  await stored(db, "update public.work_projects set updated_at=now()-interval '2 days' where id=$1", [ids.project]);
  for (let pass = 0; pass < 3; pass++) { const next = await scalar(db, 'select public.claim_work_project() c'); assert.notEqual(next?.id, ids.project); }
  await scalar(db, 'select public.project_standing_resume($1,null) r', [ids.project]).catch(() => null);
  assert.deepEqual([(await project(db, ids.project)).status, await missions()], ['completed', before]);
}
const sha = n => n.toString(16).padStart(2, '0').repeat(20);

test('a Director with its workers delivers three milestones, while another project goes its own way', async () => {
  const db = await whole.fresh(), large = await approved(db, {milestones: 3}), small = await approved(db, {covered: true});
  await milestone(db, large, 0, sha(1));

  // The other project starts in between and is delivered in between.
  await asked(db, small);
  await decide(db, commission(small, 0));

  // The second milestone of the first: a defect is returned and repaired by the same package.
  await asked(db, large);
  await decide(db, commission(large, 1));
  const defect = await attempt(db, large, sha(2)), second = await packageAt(db, large, 1);
  assert.equal(defect.binding.baseSha, sha(1), 'it builds on the accepted milestone');
  assert.equal(second.worker_id, large.interface, 'another worker carries it');
  await asked(db, large);
  await assert.rejects(decide(db, [{...accept(second, defect), checks: []}]), /acceptance/, 'nothing is accepted without its evidence');
  await lost(db); // the session that made the refused decision ends without an answer, and is taken up again
  await decide(db, [{action: 'evaluate_package', packageId: second.id, assignmentId: defect.job.id, accepted: false, findings: ['The second player cannot move']}, {action: 'repair_package', packageId: second.id}]);
  assert.equal(await settle(db, large), null, 'the repair is due');
  const repaired = await attempt(db, large, sha(3));
  assert.equal((await packageAt(db, large, 1)).id, second.id, 'the same package, with its scope and its history');
  await asked(db, large);
  await decide(db, [accept(second, repaired)]);
  assert.equal(await finish(db, large, 'advance', {head: sha(3), taskId: repaired.job.id, verification: repaired.verification, summary: 'Reviewed'}), true);

  // The small project was not touched by any of it.
  assert.equal(await settle(db, small), null);
  const other = await attempt(db, small, sha(9));
  await asked(db, small);
  await decide(db, [accept(await packageAt(db, small, 0), other)]);
  assert.equal(await finish(db, small, 'advance', {head: sha(9), taskId: other.job.id, verification: other.verification, summary: 'Reviewed'}), true);
  assert.equal((await project(db, small.project)).phase, 'delivery');

  const last = await milestone(db, large, 2, sha(4));
  assert.deepEqual((await db.query('select milestone_index,status from public.project_work_packages where project_id=$1 order by 1', [large.project])).rows.map(r => r.status), ['accepted', 'accepted', 'accepted']);
  for (const [ids, done] of [[large, last], [small, other]]) await completed(db, ids, done);
});

test('a package goes only to capable workers of the Director, with an independent review, inside the approved scope, once', async () => {
  const db = await whole.fresh(), ids = await approved(db, {milestones: 2});
  await asked(db, ids);
  const {job} = await claimAssignment(db), [command] = commission(ids, 0);
  const refused = async commands => { await db.query('begin'); try { return await db.query('select public.project_org_decide($1,$2,$3)', [job.id, job.lease, JSON.stringify(commands)]).then(() => null, e => e.message); } finally { await db.query('rollback'); } };
  for (const [commands, message] of [
    [[{...command, workerId: ids.root}], /capable workers/], [[{...command, reviewerId: ids.developer}], /Independent technical reviewer/],
    [[{...command, paths: ['app/']}], /delegated scope/], [[command, command], /unique constraint/], [[{...command, milestoneIndex: 2}], /approved work package/],
    [[{action: 'appoint', kind: 'manager', name: 'Middle manager'}], /appoints workers/], [[{action: 'replace_leader', nodeId: ids.developer, reason: 'x'}], /Unsupported management action/],
    [[{action: 'close'}], /closure/]]) assert.match(await refused(commands) ?? 'accepted', message, String(message));
  assert.equal(await scalar(db, 'select count(*)::int from public.project_work_packages where project_id=$1', [ids.project]), 0);
  assert.equal(await refused([command, READY]), null);
});

test('a contract given twice is one contract, also when two sessions give it at once; a changed one is refused', async () => {
  const db = await whole.fresh(), ids = await approved(db, {milestones: 1}), rival = await whole.connect(await scalar(db, 'select current_database()'));
  try {
    await asked(db, ids);
    await decide(db, commission(ids, 0));
    assert.equal(await settle(db, ids), null);
    await attempt(db, ids, sha(1));
    await asked(db, ids);
    const {job} = await claimAssignment(db);
    await db.query('reset role'); // what the decisions call inside the database; no session of the application may
    const rows = async () => (await db.query('select to_jsonb(c) r from public.project_worker_contracts c where project_id=$1 order by id', [ids.project])).rows.map(x => x.r);
    const before = await rows(), given = before.find(c => c.role === 'development');
    assert.equal(before.length, 3);
    const give = (client, contract = given.contract, lease = job.lease) => client.query('select public.project_smart_contract($1,$2,$3,$4,$5,$6,null,null) id',
      [job.id, lease, given.worker_id, given.role, JSON.stringify(contract), given.package_id]).then(r => r.rows[0].id);
    await db.query('begin');
    assert.equal(await give(db), given.id);
    let settled = false;
    const second = give(rival).then(id => { settled = true; return id; });
    await new Promise(done => setTimeout(done, 300));
    assert.equal(settled, false, 'the other session waits for the first');
    await db.query('commit');
    assert.equal(await second, given.id);
    await assert.rejects(give(db, {...given.contract, tokens: given.contract.tokens - 1}), /Existing SMART contract conflicts/);
    await assert.rejects(give(db, given.contract, '00000000-0000-4000-8000-000000000000'), /Live management assignment required/);
    for (const change of ["update public.project_organization_nodes set deadline=now()-interval '1 second' where id=$1", 'update public.managed_agents set version=version+1 where id=(select agent_id from public.project_organization_nodes where id=$1)']) {
      await db.query('begin');
      try { await db.query("set local session_replication_role='replica'"); await db.query(change, [given.worker_id]); await db.query("set local session_replication_role='origin'");
        await assert.rejects(give(db), /Existing SMART contract conflicts/, change); } finally { await db.query('rollback'); }
    }
    assert.deepEqual(await rows(), before);
  } finally { await rival.end(); }
});

test('a package that keeps failing stops at its attempts, with its findings kept and without another start', async () => {
  const db = await whole.fresh(), ids = await approved(db, {milestones: 2});
  await asked(db, ids);
  await decide(db, commission(ids, 0)); // two attempts
  let pkg;
  for (let turn = 1; turn <= 2; turn++) {
    assert.equal(await settle(db, ids), null);
    const done = await attempt(db, ids, sha(turn));
    pkg = await packageAt(db, ids, 0);
    await asked(db, ids);
    await decide(db, [{action: 'evaluate_package', packageId: pkg.id, assignmentId: done.job.id, accepted: false, findings: ['The board is empty, attempt ' + turn]}, ...(turn < 2 ? [{action: 'repair_package', packageId: pkg.id}] : [])]);
  }
  // The Director may decide once more; a third attempt is refused, and then the project stops by name.
  await asked(db, ids);
  const {job} = await claimAssignment(db), say = commands => db.query('select public.project_org_decide($1,$2,$3)', [job.id, job.lease, JSON.stringify(commands)]);
  await assert.rejects(say([{action: 'repair_package', packageId: pkg.id}]), /attempt|repair/i);
  await say([READY]);
  const answer = await settle(db, ids);
  assert.match(answer.blocked, /made no change to the development work/);
  assert.equal((await project(db, ids.project)).status, 'blocked');
  const kept = await packageAt(db, ids, 0);
  assert.match(JSON.stringify(kept), /The board is empty, attempt 2/, 'the findings stay with the package');
  assert.equal(await scalar(db, "select count(*)::int from public.agent_missions where project_id=$1 and project_kind='development' and created_at>now()-interval '1 hour'", [ids.project]), 2);
});

test('the same database refusal of the same saved state is not bought again; changed evidence resumes the project by itself', async () => {
  const db = await whole.fresh(), ids = await approved(db, {milestones: 1, covered: true});
  const refusal = 'Mission state operation failed: {"code":"P0001","message":"Current package attempt evidence required"}';
  const sessions = () => scalar(db, "select count(*)::int from public.agent_missions where project_id=$1 and project_kind='management' and detail=$2", [ids.project, refusal]);
  const resume = () => scalar(db, 'select public.project_standing_resume($1) r', [ids.project]);
  const later = () => stored(db, "update public.project_events set created_at=created_at-interval '3 days' where project_id=$1", [ids.project]);
  // The Director's sessions, each refused by the database in the same words.
  let answer;
  for (let turn = 1; turn <= 6 && !answer?.blocked; turn++) {
    answer = await settle(db, ids);
    if (answer?.waiting) answer = await settle(db, ids); // the pass that puts the saved work back
    if (answer?.blocked) break;
    const {job} = await claimAssignment(db);
    await stored(db, "update public.mission_assignments set status='failed',lease=null,lease_until=null,result=jsonb_build_object('error',$2::text) where id=$1", [job.id, refusal]);
    await stored(db, "update public.agent_missions set status='blocked',detail=$2 where id=$1", [job.mission_id, refusal]);
  }
  assert.match(answer.blocked, /bounded retry authority/);
  assert.equal(await sessions(), 2, 'two failures of the same step stop it');
  await later();
  for (let pass = 0; pass < 3; pass++) assert.equal((await resume()).kind, 'unchanged_management_rejection');
  assert.equal((await project(db, ids.project)).status, 'blocked');
  assert.equal(await sessions(), 2, 'no session is bought for an unchanged refusal');
  assert.equal((await events(db, ids.project)).filter(e => e.event === 'management_retry_held').length, 1, 'recorded once');
  assert.match(JSON.stringify((await project(db, ids.project)).impediment), /Current package attempt evidence required/, 'the blocker is named');
  // Something changed in the saved state.
  await stored(db, "insert into public.project_events(project_id,event,data) values($1,'note','{\"text\":\"The refused evidence was corrected\"}')", [ids.project]);
  assert.equal((await resume()).resumed, true);
  assert.equal((await project(db, ids.project)).status, 'running');
});
