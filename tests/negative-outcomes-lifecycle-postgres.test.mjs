import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {
  startRelease, seed, stored, tick, claimAssignment, decide, elapse, resume, failJob, project, pkg, node, events, sessions,
  contract, contractHash, one, scalar,
} from './helpers/negative-outcomes-lifecycle.mjs';

// A negative outcome of an organization project must reach the manager responsible for it, in every shape:
// a failed final assessment or deployed browser check, a failed lifecycle job, a lifecycle window that ran out,
// a contracted job refused at admission, and a management session that changed nothing. This suite runs the
// release's own definitions (tests/fixtures/negative-outcomes-release.sql) with
// 20261220070000_negative_outcomes_reach_manager.sql applied exactly as written, and drives each outcome
// through the worker's own calls: the scheduler, the management decision, the contract and package commands,
// the claim, finish_work_project, the owner's controls and the standing resume. Each runs in the direct shape
// (a Project Director with two workers) and in a hierarchy (a Project Director, a manager, two workers).
// Synthetic projects only.
const SHAPES = ['direct', 'hierarchy'];
const NAMED_WAIT = 'This stop resumes when its recorded project state changes.';
const UNAVAILABLE = 'Final package repair unavailable within its bounded authority: ';
const RETAINED = '. Saved work, findings and usage records are retained.';
const JOB_STOP = 'The assessment worker failed before its result could be verified: ';
const JOB_STOP_END = '. Prior work and charges remain saved; this is not evidence that the implementation needs another coding job.';
const UNCHANGED = 'Project management made no change to the assessment work; the next decision waits for a change or ';
const IDENTICAL = 'The same acceptance failure remains after targeted repair. No identical repair was started; saved work, findings and usage records are retained.';
const FINDING = 'requirement-narrow-screen: The board is still clipped at 390px width';
const DEPLOYED_WAIT = 'Actual deployed browser acceptance failed; the responsible manager decides the bounded repair of the package that carries the verified head.';

let release;
before(async () => { release = await startRelease(); }, {timeout: 600000});
after(async () => { await release?.stop(); });

// What no negative outcome may change: the project's own bounds and its approved scope.
const bounds = p => ({cycles: p.cycles, maxCycles: p.max_cycles, maxMissions: p.max_missions, tokens: String(p.token_allowance),
  deadline: p.deadline.toISOString(), scope: p.approved_hash, approval: p.approval_hash});
const attempts = (db, id) => scalar(db, 'select count(*)::int n from public.project_work_package_attempts where package_id=$1', [id]);
const roleContracts = async (db, ids) => (await db.query('select * from public.project_worker_contracts where package_id=$1 order by role', [ids.package])).rows;
// The direct two-worker shape is the scheduler's own predicate, not the number of nodes alone.
const directShape = (db, ids) => scalar(db, 'select public.project_org_direct_package_evidence($1) is not null d', [ids.project]);
// The same contract, with a later deadline within its bounds: the manager's governed amendment.
async function amendment(db, contractId, assignmentId, hours = 2) {
  const c = await contract(db, contractId);
  return {action: 'authorize_assignment', assignmentId, expectedContractHash: await contractHash(db, c.contract),
    smart: {...c.contract, deadline: new Date(Date.now() + hours * 3600e3).toISOString()}};
}

for (const shape of SHAPES) {
  test(`a failed final assessment reopens the accepted package that carries the verified head for its manager, who repairs it within the package's authority (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape});
    assert.equal(await directShape(db, ids), shape === 'direct');
    const start = await project(db, ids.project);

    const first = await tick(db);
    assert.equal(first.action, 'wait');
    assert.equal(first.schedule.nodeId, ids.manager, 'the session belongs to the manager of the package');
    let w = await pkg(db, ids.package);
    assert.equal(w.status, 'rejected');
    assert.deepEqual(w.findings, [FINDING], 'the findings are the failed checks of the stored review, derived in the database');
    assert.equal(w.evidence.independentFailure.source, 'assessment_review');
    assert.equal(w.evidence.independentFailure.head, ids.head);
    const reopened = await events(db, ids.project, 'package_reopened_by_independent_failure');
    assert.equal(reopened.length, 1);
    assert.equal(reopened[0].data.packageId, ids.package);
    assert.equal(reopened[0].data.managerId, ids.manager);
    assert.equal(reopened[0].data.paidInference, 0);
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not asked');
    assert.deepEqual(bounds(await project(db, ids.project)), bounds(start), 'the reopen spends no cycle and changes no bound');
    assert.equal(await attempts(db, ids.package), 1, 'the reopen spends no attempt');

    // One bounded repair: the role contracts admit the next assignment, with the later deadline the manager
    // sends within the package's own deadline.
    const before = await roleContracts(db, ids);
    const later = new Date(Date.now() + 8 * 3600e3).toISOString();
    const capacity = {};
    for (const c of before) capacity[c.role] = {deadline: later, expectedContractHash: await contractHash(db, c.contract)};
    const session = await decide(db, [{action: 'repair_package', packageId: ids.package, capacity}]);
    assert.equal(session.node, ids.manager);
    assert.equal((await pkg(db, ids.package)).status, 'repair');
    const after = await roleContracts(db, ids);
    for (const [index, c] of after.entries()) {
      assert.equal(c.deadline.toISOString(), later, c.role + ' contract window');
      assert.equal(new Date(c.contract.deadline).toISOString(), later);
      assert.equal(c.token_limit, before[index].token_limit, 'tokens are never raised');
      assert.equal(c.contract.tokens, before[index].contract.tokens);
    }
    assert.deepEqual(after.map(c => [c.role, c.max_assignments]), [['development', 2], ['review', 1]],
      'one more assignment only where the contract has used its own');
    const amended = await events(db, ids.project, 'worker_resource_amended');
    assert.equal(amended.length, 2);
    for (const e of amended) { assert.equal(e.data.kind, 'package-repair-capacity-v1'); assert.equal(e.data.paidInference, 0); }

    const second = await tick(db);
    assert.equal(second.action, 'handled');
    const p = await project(db, ids.project);
    assert.equal(p.status, 'running');
    assert.equal(p.phase, 'development', 'the repair runs as the package retry');
    assert.equal((await pkg(db, ids.package)).status, 'queued');
    const started = await sessions(db, ids);
    assert.equal(started.length, 1, 'one management session, for the package manager');
    assert.equal(started[0].project_evidence.organizationNodeId, ids.manager);
  });

  test(`without the change a failed final assessment never reaches its package (${shape})`, async () => {
    const db = await release.fresh('released');
    const ids = await seed(db, {shape});
    const first = await tick(db);
    assert.equal((await pkg(db, ids.package)).status, 'accepted');
    assert.equal((await events(db, ids.project, 'package_reopened_by_independent_failure')).length, 0);
    if (shape === 'hierarchy') assert.equal(first.schedule.nodeId, ids.root, 'the Project Director is asked instead of the package manager');
    else assert.equal(first.schedule, null, 'the scheduler leaves it to the worker');
  });

  test(`a final assessment failure without a bounded repair stops by name before any session and resumes when its limit changes (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape});
    await stored(db, 'update public.project_work_packages set max_attempts=1 where id=$1', [ids.package]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, UNAVAILABLE + 'the package attempt limit is reached' + RETAINED);
    const p = await project(db, ids.project);
    assert.equal(p.status, 'blocked');
    assert.equal(p.detail, first.detail);
    assert.equal((await sessions(db, ids)).length, 0, 'no management session is started for a repair that cannot run');
    const w = await pkg(db, ids.package);
    assert.equal(w.status, 'rejected');
    assert.deepEqual(w.findings, [FINDING]);
    const unavailable = await events(db, ids.project, 'package_repair_unavailable');
    assert.equal(unavailable.length, 1);
    assert.equal(unavailable[0].data.packageId, ids.package);
    assert.equal(unavailable[0].data.limit, 'the package attempt limit is reached');
    assert.equal(unavailable[0].data.paidInference, 0);
    const [block] = await events(db, ids.project, 'block');
    assert.equal(block.data.namedStop, 'repair_unavailable');

    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_unavailable', reason: NAMED_WAIT});
    await elapse(db, ids.project, 70);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_unavailable', reason: NAMED_WAIT},
      'no recovery interval restarts a repair that still cannot run');

    // The limit that stopped it changes: the stop resumes and the manager decides.
    await stored(db, 'update public.project_work_packages set max_attempts=2 where id=$1', [ids.package]);
    const resumed = await resume(db, ids.project);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.kind, 'repair_unavailable');
    const next = await tick(db);
    assert.equal(next.schedule.nodeId, ids.manager);
  });

  test(`a final assessment failure that no single accepted package carries stops by name and reopens nothing (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape});
    await stored(db, "update public.project_work_packages set evidence=jsonb_set(evidence,'{head}',to_jsonb(repeat('cd',20))) where id=$1", [ids.package]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, UNAVAILABLE + 'no single accepted package carries the verified head' + RETAINED);
    assert.equal((await pkg(db, ids.package)).status, 'accepted');
    assert.equal((await sessions(db, ids)).length, 0);
    const [unavailable] = await events(db, ids.project, 'package_repair_unavailable');
    assert.equal(unavailable.data.packageId, null);
    assert.deepEqual(unavailable.data.findings, [FINDING]);
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_unavailable', reason: NAMED_WAIT});
  });

  test(`a final assessment failure identical to the one a targeted repair already answered stops by name before any session (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape});
    await stored(db, `insert into public.project_events(project_id,event,data,created_at) values($1,'retry',
      jsonb_build_object('findings',$2::jsonb,'scopeHash',$3::text,'milestoneIndex',0,'detail','Targeted repair'),now()-interval '2 hours')`,
    [ids.project, JSON.stringify([FINDING]), ids.scope]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, UNAVAILABLE + 'the same acceptance failure remains after targeted repair' + RETAINED);
    assert.equal((await sessions(db, ids)).length, 0, 'no session is started to repeat an identical repair');
    assert.equal((await pkg(db, ids.package)).status, 'rejected');
    const [unavailable] = await events(db, ids.project, 'package_repair_unavailable');
    assert.equal(unavailable.data.packageId, ids.package);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_unavailable', reason: NAMED_WAIT});
  });

  test(`a failed lifecycle job that cannot be rerun stops by name, asks no manager and resumes only on a recorded change (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed', contracted: false});
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, JOB_STOP + ids.lifecycle.failure + JOB_STOP_END);
    assert.equal((await sessions(db, ids)).length, 0, 'no management session decides a failure nobody can repair');
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not flagged');
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
    await elapse(db, ids.project, 70);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT},
      'no backoff round starts another session');

    // A recorded change of the lifecycle work resumes it once; the same failure stops again by name.
    await stored(db, "update public.mission_assignments set detail='Provider outcome reconciled; the review is still incomplete.' where id=$1", [ids.lifecycle.review]);
    assert.equal((await resume(db, ids.project)).resumed, true);
    const again = await tick(db);
    assert.equal(again.action, 'block');
    assert.match(again.detail, /^The assessment worker failed before its result could be verified: /);
    assert.equal((await sessions(db, ids)).length, 0);
  });

  test(`a failed lifecycle job is rerun once by its manager, and a second failure stops by name (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed'});
    const first = await tick(db);
    assert.equal(first.action, 'wait');
    assert.equal(first.schedule.nodeId, ids.manager, 'the manager of the contract decides the rerun');
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false);

    await decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review)]);
    const [rerun] = (await events(db, ids.project, 'worker_resource_amended')).filter(e => e.data.kind === 'lifecycle-rerun-v1');
    assert.equal(rerun.data.paidInference, 0);
    assert.equal((await one(db, 'select status from public.mission_assignments where id=$1', [ids.lifecycle.review])).status, 'queued');

    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, ids.lifecycle.review, 'the rerun is admitted against the amended contract');
    assert.equal(claim.job.status, 'running');
    await failJob(db, ids.lifecycle.review, ids.lifecycle.mission, 'The rerun also failed before a verdict.');

    const third = await tick(db);
    assert.equal(third.action, 'block');
    assert.equal(third.detail, JOB_STOP + 'The rerun also failed before a verdict.' + JOB_STOP_END);
    assert.equal((await sessions(db, ids)).length, 1, 'no session after the one bounded rerun');
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
  });

  test(`a lifecycle mission stopped by its own window is reopened by its manager's governed amendment (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'expired_window'});
    const first = await tick(db);
    assert.equal(first.action, 'wait');
    assert.equal(first.schedule.nodeId, ids.manager);
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false);

    // The amendment keeps the contract as it was admitted; only its window moves, within its bounds.
    await decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review)]);
    const m = await one(db, 'select status,detail,deadline from public.agent_missions where id=$1', [ids.lifecycle.mission]);
    assert.equal(m.status, 'running');
    assert.equal(m.detail, null);
    assert.ok(m.deadline > new Date() && m.deadline <= (await project(db, ids.project)).deadline, 'within the project deadline');
    const [reopened] = await events(db, ids.project, 'mission_window_reopened');
    assert.equal(reopened.data.missionId, ids.lifecycle.mission);
    assert.equal(reopened.data.paidInference, 0);

    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, ids.lifecycle.review);
    assert.equal(claim.job.status, 'running');
  });

  test(`a lifecycle mission stopped by its own window is reopened by its manager's new governed contract for its unexecuted work (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'expired_window', contracted: false});
    const first = await tick(db);
    assert.equal(first.schedule.nodeId, ids.manager, 'the manager of the worker the unexecuted job is bound to');
    // A review that reads more than the worker's own input limit, within the read-only ceiling of a running mission.
    const smart = {capability: 'analysis', objective: 'Review the assessment of the delivered game',
      instruction: 'Review the assessment of the delivered game against every approved scenario.',
      deliverable: 'A review verdict with one check per approved scenario',
      acceptance: [{criterion: 'Every approved scenario is checked', evidence: 'One check per scenario'}], paths: [],
      inventory: [{item: 'The composed assessment', contextChars: 20000}], parentObjective: ids.managerObjective,
      estimate: {basis: 'declared_inventory', tokens: 20000, seconds: 900, rationale: 'One bounded review.', uncertainty: 'Low.'},
      tokens: 40000, deadline: new Date(Date.now() + 2 * 3600e3).toISOString(), maxAssignments: 1};
    await decide(db, [{action: 'authorize_assignment', assignmentId: ids.lifecycle.review, smart}]);
    const created = await one(db, 'select id from public.project_worker_contracts where target_assignment=$1', [ids.lifecycle.review]);
    const m = await one(db, 'select status,detail from public.agent_missions where id=$1', [ids.lifecycle.mission]);
    assert.deepEqual(m, {status: 'running', detail: null});
    const [reopened] = await events(db, ids.project, 'mission_window_reopened');
    assert.equal(reopened.data.contractId, created.id);
    assert.equal(reopened.data.paidInference, 0);
    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, ids.lifecycle.review);
    assert.equal(claim.job.status, 'running');
  });

  test(`a contracted job refused at admission returns to its manager once, who authorizes it again (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'refused'});
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal(await claimAssignment(db), null, 'the refused assignment is set aside');
    const returned = await events(db, ids.project, 'assignment_returned_to_manager');
    assert.equal(returned.length, 1);
    assert.equal(returned[0].data.assignmentId, ids.lifecycle.review);
    assert.equal(returned[0].data.managerId, ids.manager);
    assert.equal(returned[0].data.contractId, ids.lifecycle.contract);
    assert.equal(returned[0].data.reason, 'SMART authority changed or expired');
    assert.equal(returned[0].data.paidInference, 0);
    assert.equal((await node(db, ids.manager)).decision_needed, true);
    const job = await one(db, 'select status,attempts from public.mission_assignments where id=$1', [ids.lifecycle.review]);
    assert.deepEqual(job, {status: 'queued', attempts: 0}, 'nothing is spent on the refusal');
    await stored(db, 'update public.mission_assignments set available_at=now() where id=$1', [ids.lifecycle.review]);
    assert.equal(await claimAssignment(db), null);
    assert.equal((await events(db, ids.project, 'assignment_returned_to_manager')).length, 1, 'once per assignment, reason and contract');

    const second = await tick(db);
    assert.equal(second.schedule.nodeId, ids.manager);
    await decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review)]);
    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, ids.lifecycle.review);
    assert.equal(claim.job.status, 'running');
  });

  test(`without the change a refused contracted job reaches nobody (${shape})`, async () => {
    const db = await release.fresh('released');
    const ids = await seed(db, {shape, state: 'refused'});
    await tick(db);
    assert.equal(await claimAssignment(db), null);
    assert.equal((await events(db, ids.project, 'assignment_returned_to_manager')).length, 0);
    assert.equal((await node(db, ids.manager)).decision_needed, false);
  });

  test(`a covered project's management session that changed nothing is braked, keeps its flag and resumes on the recovery interval (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'completed'});
    await directWork(db, ids, shape);
    const first = await tick(db);
    assert.equal(first.schedule.nodeId, ids.root, 'the Project Director decides the completed assessment');
    await decide(db, [{action: 'ready'}]);
    const [session] = await sessions(db, ids);
    assert.equal(session.project_evidence.readyOnly, true);
    assert.equal(session.project_evidence.unchanged, true);

    const second = await tick(db);
    assert.equal(second.action, 'block');
    assert.equal(second.detail, UNCHANGED + 'the recovery interval.');
    assert.equal((await node(db, ids.root)).decision_needed, true, 'the braked manager keeps its decision flag');
    const waiting = await resume(db, ids.project);
    assert.equal(waiting.waiting, true);
    assert.equal(waiting.kind, 'management_unchanged');
    assert.equal(waiting.round, 1);
    await elapse(db, ids.project, 6);
    const resumed = await resume(db, ids.project);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.kind, 'management_unchanged');

    const third = await tick(db);
    assert.equal(third.schedule.nodeId, ids.root, 'the recovery interval allows one more session');
    await decide(db, [{action: 'ready'}]);
    const fourth = await tick(db);
    assert.equal(fourth.action, 'block');
    assert.equal(fourth.detail, UNCHANGED + 'the recovery interval.');
    assert.equal((await sessions(db, ids)).length, 2);
  });

  test(`an uncovered project's brake is lifted by the owner's resume and promises no recovery interval (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, covered: false, state: 'completed'});
    await directWork(db, ids, shape);
    assert.equal((await tick(db)).schedule.nodeId, ids.root);
    await decide(db, [{action: 'ready'}]);
    const second = await tick(db);
    assert.equal(second.action, 'block');
    assert.equal(second.detail, UNCHANGED + 'your resume.');
    assert.equal(await resume(db, ids.project), null, 'without standing authorization nothing resumes it on its own');
    await elapse(db, ids.project, 180);
    assert.equal(await resume(db, ids.project), null);

    await db.query("select public.control_work_project($1,$2,$3,'resume')", [ids.project, ids.actor, ids.chat]);
    assert.equal((await project(db, ids.project)).status, 'running');
    const third = await tick(db);
    assert.equal(third.schedule.nodeId, ids.root, "the owner's resume allows one more session");
    await decide(db, [{action: 'ready'}]);
    const fourth = await tick(db);
    assert.equal(fourth.action, 'block');
    assert.equal(fourth.detail, UNCHANGED + 'your resume.');
    assert.equal((await sessions(db, ids)).length, 2);
  });

  test(`an uncovered project's owner resumes a stop of management that changed nothing while its lifecycle mission is stopped (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, covered: false, state: 'expired_window'});
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, [{action: 'ready'}]);
    const second = await tick(db);
    assert.equal(second.action, 'block');
    assert.equal(second.detail, UNCHANGED + 'your resume.');
    assert.equal((await one(db, 'select status from public.agent_missions where id=$1', [ids.lifecycle.mission])).status, 'blocked');

    await db.query("select public.control_work_project($1,$2,$3,'resume')", [ids.project, ids.actor, ids.chat]);
    assert.equal((await project(db, ids.project)).status, 'running', 'a stopped lifecycle mission does not refuse the resume');
    const third = await tick(db);
    assert.equal(third.schedule.nodeId, ids.manager, "the owner's resume allows one more session");
    await decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review)]);
    assert.equal((await one(db, 'select status from public.agent_missions where id=$1', [ids.lifecycle.mission])).status, 'running');
    assert.equal((await sessions(db, ids)).length, 2);
  });

  test(`a management session that committed a decision is never counted as unchanged (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'completed'});
    await directWork(db, ids, shape);
    const plan = await one(db, 'select purpose,direction,outcomes,milestones,organizations from public.project_organization_plans where node_id=$1', [ids.root]);
    assert.equal((await tick(db)).schedule.nodeId, ids.root);
    // The Director restates its plan: a committed decision, even where it leaves every record as it was.
    await decide(db, [{action: 'plan', ...plan}]);
    const [productive] = await sessions(db, ids);
    assert.equal(productive.project_evidence.readyOnly, false);
    assert.equal(productive.project_evidence.unchanged, false);
    const second = await tick(db);
    assert.equal(second.schedule.nodeId, ids.root, 'a productive session is not braked');
    await decide(db, [{action: 'ready'}]);
    const third = await tick(db);
    assert.equal(third.action, 'block');
    assert.equal(third.detail, UNCHANGED + 'the recovery interval.');
  });

  test(`a failed deployed browser check reopens the package that carries the verified head for its manager (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: null});
    await stored(db, 'select public.fixture_failed_deployed_check($1)', [ids]);
    const claim = await scalar(db, 'select public.claim_work_project() c');
    assert.equal(await scalar(db, 'select public.project_org_schedule($1,$2) r', [claim.id, claim.lease]), null,
      'the worker reports the deployed result');
    const reopened = await scalar(db, "select public.project_org_reopen_verified_package($1,$2,'deployed_browser') r", [claim.id, claim.lease]);
    assert.deepEqual(reopened, {reopened: true, packageId: ids.package, managerId: ids.manager});
    const again = await scalar(db, "select public.project_org_reopen_verified_package($1,$2,'deployed_browser') r", [claim.id, claim.lease]);
    assert.equal(again.recorded, true, 'the same failure reopens its package once');
    await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'wait', {detail: DEPLOYED_WAIT}]);
    const w = await pkg(db, ids.package);
    assert.equal(w.status, 'rejected');
    assert.deepEqual(w.findings, ['The board fits a narrow screen: narrow: The board is clipped at 390px width'],
      'one finding per failed approved scenario, from the stored acceptance units');
    assert.equal((await events(db, ids.project, 'package_reopened_by_independent_failure')).length, 1);

    const second = await tick(db);
    assert.equal(second.schedule.nodeId, ids.manager);
    await decide(db, [{action: 'repair_package', packageId: ids.package}]);
    const third = await tick(db);
    assert.equal(third.action, 'handled');
    assert.equal((await project(db, ids.project)).phase, 'development');
    assert.equal((await pkg(db, ids.package)).status, 'queued');
  });

  test(`identical findings after a targeted repair stop a covered project by name after a completed session (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: null});
    const findings = ['The board fits a narrow screen: The board is clipped at 390px width'];
    await stored(db, "update public.work_projects set phase='development',milestone_index=0,verified_sha=null,preview=null,active_mission_id=$2 where id=$1",
      [ids.project, ids.developmentMission]);
    await stored(db, `update public.project_work_packages set status='rejected',findings=$2,
      evidence=jsonb_build_object('assignmentId',evidence->'assignmentId','result',evidence->'result','decisionAssignment',evidence->'decisionAssignment') where id=$1`,
      [ids.package, JSON.stringify(findings)]);
    await stored(db, `insert into public.project_events(project_id,event,data,created_at) values($1,'retry',
      jsonb_build_object('findings',$2::jsonb,'scopeHash',$3::text,'milestoneIndex',0,'detail','Targeted repair'),now()-interval '2 hours')`,
      [ids.project, JSON.stringify(findings), ids.scope]);
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, [{action: 'repair_package', packageId: ids.package}]);
    const [session] = await sessions(db, ids);
    assert.equal(session.status, 'completed', 'the repair decision is not a failed session');
    const second = await tick(db);
    assert.equal(second.action, 'handled');
    const p = await project(db, ids.project);
    assert.equal(p.status, 'blocked');
    assert.equal(p.detail, IDENTICAL);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_identical_findings', reason: NAMED_WAIT});
  });
}

// The direct shape's own predicate decides every completed assessment in the worker; a blocked organization
// work item leaves it to the organization scheduler, where a management session is started.
async function directWork(db, ids, shape) {
  if (shape !== 'direct') return;
  await stored(db, `insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,status)
    select $1,$2,d.id,'analysis','Analyse the delivered game.','blocked' from public.project_organization_decisions d where d.assignment_id=$3`,
  [ids.project, ids.reviewer, ids.decisionJob]);
  assert.equal(await directShape(db, ids), false);
}

// Organization work the manager planned earlier, queued for the reviewer before the manager's session.
const queuedWork = (db, ids) => stored(db, `insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,status)
  select $1,$2,d.id,'analysis','Analyse the delivered game.','queued' from public.project_organization_decisions d where d.assignment_id=$3`,
[ids.project, ids.reviewer, ids.decisionJob]);

test('queued organization work still runs while a braked manager keeps its flag, and the manager is not asked again', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'completed'});
  await queuedWork(db, ids);
  assert.equal((await tick(db)).schedule.nodeId, ids.root);
  await decide(db, [{action: 'ready'}]);
  const [session] = await sessions(db, ids);
  assert.equal(session.project_evidence.unchanged, true);
  const second = await tick(db);
  assert.equal(second.schedule.nodeId, ids.reviewer, 'the queued work runs');
  assert.equal(second.action, 'wait');
  const active = await one(db, 'select m.project_kind from public.agent_missions m join public.work_projects p on p.active_mission_id=m.id where p.id=$1', [ids.project]);
  assert.equal(active.project_kind, 'organization_work');
  assert.equal((await node(db, ids.root)).decision_needed, true, 'the braked manager keeps its flag');
  assert.equal((await sessions(db, ids)).length, 1, 'no second session about the same state');
});

test('queued organization work that waits on a dependency leaves a braked manager stopped by name', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'completed'});
  await queuedWork(db, ids);
  await stored(db, 'insert into public.project_organization_dependencies(project_id,node_id,depends_on) values($1,$2,$3)',
    [ids.project, ids.reviewer, ids.developer]);
  assert.equal((await tick(db)).schedule.nodeId, ids.root);
  await decide(db, [{action: 'ready'}]);
  const second = await tick(db);
  assert.equal(second.action, 'block', 'work that cannot run does not turn the stop into an indefinite wait');
  assert.equal(second.detail, UNCHANGED + 'the recovery interval.');
  assert.equal((await node(db, ids.root)).decision_needed, true);
  assert.equal((await resume(db, ids.project)).waiting, true);
  assert.equal((await sessions(db, ids)).length, 1);
});

test("the owner resumes a paused project whose lifecycle mission completed before its window passed", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', covered: false, state: 'completed'});
  await db.query("select public.control_work_project($1,$2,$3,'pause')", [ids.project, ids.actor, ids.chat]);
  assert.equal((await project(db, ids.project)).status, 'paused');
  await stored(db, "update public.agent_missions set deadline=now()-interval '1 minute' where id=$1", [ids.lifecycle.mission]);
  await db.query("select public.control_work_project($1,$2,$3,'resume')", [ids.project, ids.actor, ids.chat]);
  assert.equal((await project(db, ids.project)).status, 'running', 'a completed mission is not an expired one');
});

test('a failed check with long evidence reopens its package with the finding bounded in the database', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'direct'});
  await stored(db, `update public.mission_assignments set result=jsonb_set(result,'{checks,0,evidence}',to_jsonb(repeat('The board is clipped. ',400)))
    where mission_id=$1 and job_key='review_again'`, [ids.assessment]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  const [finding] = (await pkg(db, ids.package)).findings;
  assert.equal(finding.length, 2000);
  assert.ok(finding.startsWith('requirement-narrow-screen: The board is clipped.') && finding.endsWith(' [truncated]'));
});

test("a repair whose capacity deadline lies beyond the package's own deadline is refused and changes nothing", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy'});
  await tick(db);
  const before = await roleContracts(db, ids);
  const beyond = new Date(Date.now() + 11 * 3600e3).toISOString();
  const capacity = {};
  for (const c of before) capacity[c.role] = {deadline: beyond, expectedContractHash: await contractHash(db, c.contract)};
  await assert.rejects(decide(db, [{action: 'repair_package', packageId: ids.package, capacity}]),
    /Bounded package repair unavailable: the development capacity deadline must match the current contract and lie between/);
  assert.equal((await pkg(db, ids.package)).status, 'rejected');
  assert.deepEqual(await roleContracts(db, ids), before);
  assert.equal((await events(db, ids.project, 'worker_resource_amended')).length, 0);
});

test('without the change a failed lifecycle job that cannot be rerun starts a management session', async () => {
  const db = await release.fresh('released');
  const ids = await seed(db, {shape: 'hierarchy', state: 'failed', contracted: false});
  const first = await tick(db);
  assert.equal(first.action, 'wait');
  assert.equal(first.schedule.nodeId, ids.manager, 'the owner of the failure exception is asked although nothing can be repaired');
  assert.equal((await sessions(db, ids)).length, 1);
});
