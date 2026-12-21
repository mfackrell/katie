import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {
  startRelease, seed, stored, tick, claimAssignment, decide, elapse, resume, failJob, failSession, project, pkg, node, events, sessions,
  contract, contractHash, one, scalar, projectWorker, addLifecycle, priorWork, passedChecks, acceptOrganization, remaining, managementStage,
  reserveCall, settleCall, capacity, completeJob, admissionDenial,
} from './helpers/negative-outcomes-lifecycle.mjs';

// A negative outcome of an organization project must reach the manager responsible for it, in every shape:
// a failed final assessment or deployed browser check, a failed lifecycle job (rerun once, or corrected when its own
// resources stopped it), a lifecycle window that ran out or that no deadline can hold, a contracted job refused at
// admission, a management session that changed nothing, a reporting line whose work was already accepted (work that
// waits for its manager, and work yet to run), and a manager whose sessions failed twice. This suite runs the
// release's own definitions (tests/fixtures/negative-outcomes-release.sql)
// with 20261220070000_negative_outcomes_reach_manager.sql applied exactly as written, and drives each outcome
// through the worker's own calls: the scheduler, the management decision, the contract and package commands,
// the claim, finish_work_project, the owner's controls and the standing resume; one drives lib/projects/worker.ts
// itself. Each runs in the direct shape (a Project Director with two workers) and in a hierarchy (a Project
// Director, a manager, two workers). Synthetic projects only.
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
const LINE = 'organization_reporting_line_reactivated';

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
async function amendment(db, contractId, assignmentId, hours = 2, change = {}) {
  const c = await contract(db, contractId);
  return {action: 'authorize_assignment', assignmentId, expectedContractHash: await contractHash(db, c.contract),
    smart: {...c.contract, deadline: new Date(Date.now() + hours * 3600e3).toISOString(), ...change}};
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
    assert.deepEqual(await events(db, ids.project, LINE), [], 'a manager whose line is active is asked without a reactivation');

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

// A failed job that the existing resource correction repairs goes to the manager of its contract, never to a named
// stop: a model request refused at admission with its measured shortfall, and a research job stopped locally by its
// own SMART token authority.
const DENIED = 'No eligible model request fits the remaining mission allowance. Saved work and all usage are preserved.';
const LOCAL_SMART = 'Mission state operation failed: {"code":"P0001","details":null,"hint":null,"message":"SMART cumulative token authority exhausted"}';
const WINDOW = 'Worker window unavailable within its bounded authority: the review assignment needs 900 seconds and the deadlines of its reporting line and of the project leave ';
const WINDOW_STOP = new RegExp('^' + WINDOW + '\\d+\\. No management session was started; saved work and usage records are retained\\.$');
const jobState = (db, id) => one(db, 'select status,attempts,detail from public.mission_assignments where id=$1', [id]);
const missionState = (db, id) => one(db, 'select status,detail from public.agent_missions where id=$1', [id]);
const attentionOf = async (db, mission) => (await db.query('select manager_id,assignment_id,reason from public.project_org_attention($1) order by reason', [mission])).rows;

// lib/missions/worker.ts for a contracted assignment refused at model-request admission (by default the fixture's
// review): the claim admits it, one routing call is reserved through the release's guards of a call and settled with
// its provider receipt, and the request that follows does not fit what remains of the assignment's contract, which
// the guards refuse and mission_call_capacity measures.
const REQUESTED = 50000;
const denied = (role, remainingTokens) => ({admissionDenied: true,
  admissionReason: `Model request requires ${REQUESTED} reserved tokens; ${remainingTokens} remain in the authorized allowance.`,
  requestedTokens: REQUESTED, remainingTokens, attemptedModels: ['fixture:execution'], detail: DENIED,
  diagnostic: {stage: role, errorType: 'MissionModelFailure', acceptedIssue: false}});
async function refusedAtAdmission(db, ids, work = {job: ids.lifecycle.review, mission: ids.lifecycle.mission, role: 'review'}) {
  const claim = await claimAssignment(db);
  assert.equal(claim?.job.id, work.job, `the claim admits the contracted ${work.role}`);
  await settleCall(db, await reserveCall(db, claim, 'fixture:routing', 3994), 1820, 'routing');
  await assert.rejects(reserveCall(db, claim, 'fixture:execution', REQUESTED), /SMART cumulative token authority exhausted/);
  const {remainingTokens} = await capacity(db, claim);
  assert.equal(remainingTokens, 40000 - 3994, `what remains of the ${work.role}'s contract after its routing call`);
  await failJob(db, work.job, work.mission, DENIED, denied(work.role, remainingTokens));
  return scalar(db, 'select public.project_worker_request_correction($1) c', [work.job]);
}

// organization.ts decides a measured shortfall without inference; expandWorkerResourceCorrections copies the saved
// contract and changes only tokens, estimate.tokens and deadline.
async function measuredCorrection(db, correction) {
  const saved = (await contract(db, correction.contractId)).contract, r = correction.resources;
  return {action: 'authorize_assignment', assignmentId: correction.assignmentId, expectedContractHash: correction.expectedContractHash,
    smart: {...saved, tokens: r.tokens, deadline: r.deadline, estimate: {...saved.estimate, tokens: r.estimatedTokens}}};
}

// A project in research, before any approved scope, with one contracted research assignment of the reviewer.
async function researchWork(db, ids) {
  const mission = await scalar(db, 'select gen_random_uuid() id'), job = await scalar(db, 'select gen_random_uuid() id');
  const instruction = 'Research primary evidence for the approved game rules.', deadline = new Date(Date.now() + 3600e3).toISOString();
  const smart = {capability: 'research', objective: 'Research the game rules', instruction, deliverable: 'Cited rule evidence',
    acceptance: [{criterion: 'Every rule is cited', evidence: 'One source per rule'}], paths: [], inventory: [{item: 'Rule sources', contextChars: 2000}],
    parentObjective: ids.managerObjective, estimate: {basis: 'declared_inventory', tokens: 15000, seconds: 900, rationale: 'One bounded search.', uncertainty: 'Low.'},
    tokens: 20000, deadline, maxAssignments: 1};
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    await db.query(`update public.work_projects set phase='research',approved_hash=null,approval_hash=null,verified_sha=null,preview=null,spec=null,
      milestone_index=0,active_mission_id=$2 where id=$1`, [ids.project, mission]);
    await db.query(`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,created_at)
      values($1,'Research the game',(select jsonb_agg(to_jsonb(a)) from public.managed_agents a where a.id=$3),'running',60000,now()+interval '1 hour',$2,'research',
       now()-interval '10 minutes')`, [mission, ids.project, ids.agents.reviewer]);
    await db.query(`insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,payload,dependencies,status,attempts,created_at)
      values($1,$2,'sources','work',$3,$4,'{"capability":"research"}','{}','queued',0,now()-interval '5 minutes')`, [job, mission, ids.agents.reviewer, instruction]);
    await db.query(`insert into public.project_organization_assignments(assignment_id,node_id,contract_hash)
      select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex') from public.project_organization_nodes n where n.id=$2`,
    [job, ids.reviewer]);
    await db.query(`insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,
      parent_hash,agent_version,token_limit,deadline,max_assignments) values($1,$2,$3,$4,$5,'work',$6,null,encode(sha256(convert_to($7::text,'UTF8')),'hex'),1,20000,$8,1)`,
    [ids.project, ids.manager, ids.reviewer, ids.decisionJob, job, JSON.stringify(smart), ids.managerObjective, deadline]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return {mission, job, contract: (await one(db, 'select id from public.project_worker_contracts where target_assignment=$1', [job])).id};
}

for (const shape of SHAPES) {
  test(`a contracted job refused at model-request admission is corrected by the manager of its contract with the measured shortfall (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'pending'});
    const correction = await refusedAtAdmission(db, ids);
    const saved = await contract(db, ids.lifecycle.contract);
    assert.deepEqual(correction.resources, {tokens: 57988, estimatedTokens: 50000, deadline: saved.contract.deadline},
      'the settled routing usage is kept and the refused request is reserved');
    assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [{manager_id: ids.manager, assignment_id: ids.lifecycle.review, reason: 'resource_correction'}]);
    const first = await tick(db);
    assert.equal(first.action, 'wait', 'no named stop: the correction is its manager\'s decision');
    assert.equal(first.schedule.nodeId, ids.manager, 'the manager of the contract decides it');
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not asked');

    await decide(db, [await measuredCorrection(db, correction)]);
    const amended = await events(db, ids.project, 'worker_resource_amended');
    assert.equal(amended.length, 1);
    assert.equal(amended[0].data.kind, undefined, 'a resource correction, not the one rerun');
    assert.equal(amended[0].data.paidInference, 0);
    assert.equal(Number((await contract(db, ids.lifecycle.contract)).token_limit), 57988);
    assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
    assert.equal((await missionState(db, ids.lifecycle.mission)).status, 'running');
    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, ids.lifecycle.review, 'the corrected review runs again under its amended contract');
    assert.equal(claim.job.attempts, 2);
    assert.equal((await sessions(db, ids)).length, 1);
  });

  test(`a research job stopped locally by its own SMART token authority is corrected by the manager of its contract (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: null});
    const work = await researchWork(db, ids);
    assert.equal((await claimAssignment(db)).job.id, work.job, 'the claim admits the contracted research');
    await failJob(db, work.job, work.mission, LOCAL_SMART, {detail: LOCAL_SMART, diagnostic: {stage: 'work', errorType: 'Error', acceptedIssue: false}});
    assert.deepEqual(await attentionOf(db, work.mission), [{manager_id: ids.manager, assignment_id: work.job, reason: 'resource_correction'}]);
    const first = await tick(db);
    assert.equal(first.action, 'wait');
    assert.equal(first.schedule.nodeId, ids.manager);

    // The manager's sized proposal: only tokens and the token estimate change.
    const saved = await contract(db, work.contract);
    await decide(db, [{action: 'authorize_assignment', assignmentId: work.job, expectedContractHash: await contractHash(db, saved.contract),
      smart: {...saved.contract, tokens: 45000, estimate: {...saved.contract.estimate, tokens: 40000}}}]);
    assert.equal(Number((await contract(db, work.contract)).token_limit), 45000);
    assert.equal((await jobState(db, work.job)).status, 'queued');
    assert.equal((await missionState(db, work.mission)).status, 'running');
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal((await claimAssignment(db)).job.id, work.job);
  });

  test(`a lifecycle window that no deadline within its reporting line and the project can hold stops by name before any session (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'expired_window'});
    // A worker's own deadline is never amended: this window cannot hold the review's estimate. The mission's own
    // window ended well before the project stops.
    await stored(db, "update public.project_organization_nodes set deadline=now()+interval '5 minutes' where id=$1", [ids.reviewer]);
    await stored(db, "update public.agent_missions set created_at=now()-interval '4 hours',deadline=now()-interval '2 hours' where id=$1", [ids.lifecycle.mission]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.match(first.detail, WINDOW_STOP);
    assert.equal((await sessions(db, ids)).length, 0, 'no management session is started for work no deadline can hold');
    assert.equal((await node(db, ids.manager)).decision_needed, false, 'its manager is not asked');
    if (shape === 'hierarchy') assert.equal((await node(db, ids.root)).decision_needed, false, 'nor the Project Director');
    const [block] = await events(db, ids.project, 'block');
    assert.equal(block.data.namedStop, 'window_unavailable');
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'window_unavailable', reason: NAMED_WAIT});
    await elapse(db, ids.project, 70);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'window_unavailable', reason: NAMED_WAIT}, 'no recovery interval repeats it');

    // The recorded state changes: the worker's window holds the estimate again, and its manager decides.
    await stored(db, "update public.project_organization_nodes set deadline=now()+interval '10 hours' where id=$1", [ids.reviewer]);
    assert.equal((await resume(db, ids.project)).resumed, true);
    const next = await tick(db);
    assert.equal(next.schedule.nodeId, ids.manager);
    assert.equal((await sessions(db, ids)).length, 1);
  });

  test(`a failed job whose one rerun no deadline can hold stops by name before any session (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed'});
    await stored(db, "update public.project_organization_nodes set deadline=now()+interval '5 minutes' where id=$1", [ids.reviewer]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.match(first.detail, WINDOW_STOP);
    assert.equal((await sessions(db, ids)).length, 0);
    assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [], 'the rerun is offered to nobody');
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'window_unavailable', reason: NAMED_WAIT});
  });

  test(`a failed lifecycle job whose settled calls are on the ledger is rerun once by its manager (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed'});
    await stored(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status)
      values(gen_random_uuid(),$1,gen_random_uuid(),'fixture:model',4000,3500,'completed')`, [ids.lifecycle.review]);
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review)]);
    assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
    assert.equal((await events(db, ids.project, 'worker_resource_amended')).filter(e => e.data.kind === 'lifecycle-rerun-v1').length, 1);
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal((await claimAssignment(db)).job.id, ids.lifecycle.review);
  });

  for (const [what, change] of [['objective', {objective: 'Review something else entirely'}],
    ['acceptance', {acceptance: [{criterion: 'Only one scenario is checked', evidence: 'One check'}]}]]) {
    test(`a rerun amendment that changes the assignment's ${what} is refused and changes nothing (${shape})`, async () => {
      const db = await release.fresh();
      const ids = await seed(db, {shape, state: 'failed'});
      assert.equal((await tick(db)).schedule.nodeId, ids.manager);
      const before = await contract(db, ids.lifecycle.contract), recorded = (await events(db, ids.project)).length;
      await assert.rejects(decide(db, [await amendment(db, ids.lifecycle.contract, ids.lifecycle.review, 2, change)]),
        /Resource amendment requires unchanged unexecuted assignment and exact prior contract/);
      assert.deepEqual(await contract(db, ids.lifecycle.contract), before);
      assert.equal((await jobState(db, ids.lifecycle.review)).status, 'failed');
      assert.equal((await events(db, ids.project)).length, recorded);
    });
  }

  test(`a failed job with an unsettled call stops by name, and its settlement resumes it for the manager's rerun (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed'});
    const call = await scalar(db, 'select gen_random_uuid() id');
    await stored(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,status) values($1,$2,gen_random_uuid(),'fixture:model',4000,'reserved')`,
      [call, ids.lifecycle.review]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, JOB_STOP + ids.lifecycle.failure + JOB_STOP_END);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
    await stored(db, "update public.mission_calls set status='completed',actual_tokens=3500 where id=$1", [call]);
    const resumed = await resume(db, ids.project);
    assert.equal(resumed.resumed, true, 'the settlement is a change of the recorded state');
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'and the settled job has its one rerun');
  });

  test(`unsettled package usage stops a final repair by name, and its settlement resumes it for the package manager (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape});
    const account = await scalar(db, 'select gen_random_uuid() id');
    await stored(db, `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_task_id,developer_project_id)
      values($1,'developer',$2,100000,$3,$4)`, [account, ids.actor, ids.developmentJob, ids.project]);
    await stored(db, "insert into public.benchmark_budget_calls(account_id,request_key,model,reserved_tokens,state) values($1,'fixture-call','fixture:model',1000,'reserved')", [account]);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, UNAVAILABLE + 'package usage is not yet settled' + RETAINED);
    assert.equal((await sessions(db, ids)).length, 0);
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'repair_unavailable', reason: NAMED_WAIT});
    // The settlement belongs to the package's development run, not to the lifecycle mission the state records.
    await stored(db, "update public.benchmark_budget_calls set state='settled',actual_tokens=800 where account_id=$1", [account]);
    const resumed = await resume(db, ids.project);
    assert.equal(resumed.resumed, true, 'the limit that stopped it changed');
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  });

  test(`after an inconclusive session about a package reopened by a deployed check, the package manager is asked again once the owner acts (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: null});
    await stored(db, 'select public.fixture_failed_deployed_check($1)', [ids]);
    const claim = await scalar(db, 'select public.claim_work_project() c');
    assert.equal(await scalar(db, 'select public.project_org_schedule($1,$2) r', [claim.id, claim.lease]), null);
    assert.equal((await scalar(db, "select public.project_org_reopen_verified_package($1,$2,'deployed_browser') r", [claim.id, claim.lease])).reopened, true);
    await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'wait', {detail: DEPLOYED_WAIT}]);
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, [{action: 'ready'}]);
    assert.equal((await pkg(db, ids.package)).status, 'rejected', 'the session decided nothing');
    await stored(db, "insert into public.project_events(project_id,event,data,created_at) values($1,'note','{}'::jsonb,clock_timestamp()+interval '1 second')", [ids.project]);
    const third = await tick(db);
    assert.equal(third.schedule.nodeId, ids.manager, 'the reopened package flags its manager again');
  });
}

// A parent accepts a component only when every node, dependency and package in it is accepted: certify and
// submit_component refuse 'Component or dependency incomplete', and 'Unaccepted work packages prevent component
// certification', otherwise. So the manager of an accepted component has accepted workers, and a director above it may
// be accepted too. Lifecycle work of such a component that waits for its manager's decision is decided, and runs, only
// within an active reporting line: the governed amendment and every call of the work are bounded by the remaining
// authority of the work's worker and every node above it (project_org_remaining_tokens), the manager's own session by
// that of the manager's line, and the manager's context lists only the work of active workers. The scheduler
// reactivates the line, clearing its acceptance evidence and component submissions, records it, and asks the manager.
const lineStatus = async (db, ids, names) => Object.fromEntries(await Promise.all(names.map(async name => [name, (await node(db, ids[name])).status])));
const cleared = async (db, id) => { const n = await node(db, id); return [n.status, n.evidence, n.completion_submission]; };
// A manager's acceptance of its workers on their completed work, and its submission of its component on the reviewer's.
const acceptWorkers = async (db, ids, work, submit) => [
  ...await Promise.all([ids.developer, ids.reviewer].map(async id => ({action: 'certify', nodeId: id, assignmentId: work[id],
    checks: passedChecks((await node(db, id)).acceptance, work[id])}))),
  ...submit ? [{action: 'submit_component', assignmentId: work[ids.reviewer], checks: passedChecks((await node(db, ids.manager)).acceptance, work[ids.reviewer])}] : []];
// The manager's compact proposal for listed work: the contract's own tokens and estimate, and a later deadline.
const unchanged = async (db, contractId) => {
  const c = (await contract(db, contractId)).contract;
  return {tokens: c.tokens, estimatedTokens: c.estimate.tokens, deadline: new Date(Date.now() + 2 * 3600e3).toISOString()};
};
// A new contract for the unexecuted review, as its manager commissions it.
const reviewSmart = ids => ({capability: 'analysis', objective: 'Review the assessment of the delivered game',
  instruction: 'Review the assessment of the delivered game against every approved scenario.',
  deliverable: 'A review verdict with one check per approved scenario',
  acceptance: [{criterion: 'Every approved scenario is checked', evidence: 'One check per scenario'}], paths: [],
  inventory: [{item: 'The composed assessment', contextChars: 20000}], parentObjective: ids.managerObjective,
  estimate: {basis: 'declared_inventory', tokens: 20000, seconds: 900, rationale: 'One bounded review.', uncertainty: 'Low.'},
  tokens: 40000, deadline: new Date(Date.now() + 2 * 3600e3).toISOString(), maxAssignments: 1});
// A Functional Director between the Project Director and the manager, as stored rows: the manager reports to it at the
// manager level, and its workers one level deeper.
async function functionalDirector(db, ids) {
  const [director, agent, actor] = (await db.query('select gen_random_uuid() id from generate_series(1,3)')).rows.map(r => r.id);
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    await db.query("insert into public.actors(id,name,system_prompt) values($1,'Fixture Functional Director','Fixture agent.')", [actor]);
    await db.query(`insert into public.managed_agents(id,actor_id,config) values($1,$2,jsonb_build_object('name','Functional Director',
      'instructions','Fixture agent.','research',false,'attachments',false,'development',false,'maxActiveTasks',2,'maxInputChars',16000,'reviewMode','adaptive'))`,
    [agent, actor]);
    await db.query(`insert into public.project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,
      deadline,depth,decision_needed,status,management_level)
      select $1,project_id,parent_id,$2,'manager','implementation','Functional Director','Direct the delivery of the approved game',
       jsonb_build_array('The delivery is accepted'),tools,4000000,deadline,1,false,'active','functional_director'
      from public.project_organization_nodes where id=$3`, [director, agent, ids.manager]);
    await db.query("update public.project_organization_nodes set parent_id=$2,depth=2,management_level='manager' where id=$1", [ids.manager, director]);
    await db.query('update public.project_organization_nodes set depth=3 where parent_id=$1', [ids.manager]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return director;
}

for (const [what, state, reason, listed] of [['rerun', 'failed', 'lifecycle_rerun', 'rerun'],
  ['window to reopen', 'expired_window', 'expired_window', 'windowEnded'], ['returned assignment', 'refused', 'returned_assignment', 'expired']]) {
  test(`lifecycle work that waits for the manager of an accepted component reactivates the line of the work, and the manager decides its ${what}`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy', state: null});
    const accepted = await acceptOrganization(db, ids);
    assert.deepEqual(accepted.sessions.map(s => s.node), [ids.manager, ids.root]);
    assert.deepEqual(await lineStatus(db, ids, ['root', 'manager', 'developer', 'reviewer']),
      {root: 'active', manager: 'accepted', developer: 'accepted', reviewer: 'accepted'});
    assert.ok((await node(db, ids.manager)).evidence.directorSubmission, "the Project Director accepted the manager's submission");
    await addLifecycle(db, ids, state);
    const resources = await unchanged(db, ids.lifecycle.contract);
    if (state === 'refused') {
      assert.equal((await tick(db)).action, 'lifecycle');
      assert.equal(await claimAssignment(db), null, 'the refused assignment returns to its manager');
    }
    assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [{manager_id: ids.manager, assignment_id: ids.lifecycle.review, reason}]);
    assert.equal(await remaining(db, ids.reviewer), 0, 'no call or amendment of the work fits a line whose work was accepted');

    const first = await tick(db);
    assert.equal(first.action, 'wait');
    assert.equal(first.schedule.nodeId, ids.manager, 'the manager responsible for the work is asked');
    assert.deepEqual(await lineStatus(db, ids, ['root', 'manager', 'developer', 'reviewer']),
      {root: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'}, 'the line of the work, not the rest of the component');
    for (const id of [ids.manager, ids.reviewer]) assert.deepEqual(await cleared(db, id), ['active', null, null], 'accepted again only after a new submission');
    assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data), [{managerId: ids.manager, missionId: ids.lifecycle.mission,
      work: [{assignmentId: ids.lifecycle.review, reason, workerId: ids.reviewer}],
      nodes: [{nodeId: ids.reviewer, kind: 'worker', priorStatus: 'accepted', submissionCleared: false},
        {nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}], paidInference: 0}]);
    assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not asked');
    assert.ok(await remaining(db, ids.reviewer) > 0, 'the work fits its reactivated line');

    // The manager's context lists the work, and the decision it leads to commits and runs it.
    const stage = await managementStage(db, ids.project);
    assert.deepEqual(stage.resource.map(s => [s.assignmentId, Boolean(s[listed])]), [[ids.lifecycle.review, true]]);
    await decide(db, stage.correct(resources));
    assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
    assert.equal((await missionState(db, ids.lifecycle.mission)).status, 'running');
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal((await claimAssignment(db)).job.id, ids.lifecycle.review, 'the work its manager decided runs');
    assert.equal((await events(db, ids.project, LINE)).length, 1, 'reactivated once');
    assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.root, ids.manager]);
  });
}

test('an accepted Functional Director above the manager is reactivated with the line of the work, and the manager decides it in one session', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  const accepted = await acceptOrganization(db, ids);
  assert.deepEqual(accepted.sessions.map(s => s.node), [ids.manager, ids.director, ids.root]);
  const all = ['root', 'director', 'manager', 'developer', 'reviewer'];
  assert.deepEqual(await lineStatus(db, ids, all), {root: 'active', director: 'accepted', manager: 'accepted', developer: 'accepted', reviewer: 'accepted'});
  await addLifecycle(db, ids, 'failed');
  assert.equal(await remaining(db, ids.manager), 0, "the manager's own session has no authority while the director above it is accepted");

  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager);
  assert.deepEqual(await lineStatus(db, ids, all), {root: 'active', director: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
  for (const id of [ids.director, ids.manager, ids.reviewer]) assert.deepEqual(await cleared(db, id), ['active', null, null]);
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data.nodes), [[
    {nodeId: ids.reviewer, kind: 'worker', priorStatus: 'accepted', submissionCleared: false},
    {nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true},
    {nodeId: ids.director, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}]]);
  assert.equal((await node(db, ids.director)).decision_needed, false, 'the director decides again once the manager submits again');
  assert.equal((await node(db, ids.root)).decision_needed, false);
  assert.ok(await remaining(db, ids.manager) > 0, "the manager's session runs within its line");
  assert.ok(await remaining(db, ids.reviewer) > 0);

  const stage = await managementStage(db, ids.project);
  assert.deepEqual(stage.resource.map(s => [s.assignmentId, s.rerun]), [[ids.lifecycle.review, true]]);
  await decide(db, stage.correct(await unchanged(db, ids.lifecycle.contract)));
  assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
  assert.equal((await tick(db)).action, 'lifecycle');
  assert.equal((await claimAssignment(db)).job.id, ids.lifecycle.review);
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.director, ids.root, ids.manager]);
});

// Contracted lifecycle work yet to run on a reporting line with an accepted node: the release admits its claim, since
// an accepted worker may run, but refuses each of its calls, since the remaining authority of a line is 0 while a node
// of it is accepted, so the job fails as an admission denial with nothing remaining and the project stops by name. Its
// claim reactivates the line first, within the claim and under its mission-state lock, as the scheduler reactivates
// the line of listed work, and records it with the reason claimed_assignment. Nobody is asked: the work runs within
// its contract, and its outcome reaches its manager as every outcome does.
const APPROVED = {verdict: 'approved', checks: [{id: 'requirement-narrow-screen', passed: true, evidence: 'Fits'},
  {id: 'requirement-moves', passed: true, evidence: 'Moves alternate'}]};
const decisionFlags = async (db, ids) => (await db.query('select id,decision_needed from public.project_organization_nodes where project_id=$1 order by id',
  [ids.project])).rows;
// The direct shape asks its Project Director only about waiting work, so its workers are accepted in a session before
// any scope is approved: the project is in research, or in specification, with no lifecycle mission open.
const beforeScope = (db, ids, phase = 'research') => stored(db, `update public.work_projects set phase=$2,approved_hash=null,approval_hash=null,
  verified_sha=null,preview=null,spec=null,milestone_index=0,active_mission_id=null where id=$1`, [ids.project, phase]);
// The claim of contracted work yet to run, of the given worker, on a line whose every node below the Project Director
// was accepted: the claim reactivates the line of the work and nothing else, records it and asks nobody, and the work
// is admitted with its contract's remainder; its calls are admitted within the contract, it completes, and its outcome
// reaches its manager with nothing stopped by name.
async function claimedOnAcceptedLine(db, ids, shape, work, result) {
  const names = shape === 'hierarchy' ? ['root', 'manager', 'developer', 'reviewer'] : ['root', 'developer', 'reviewer'];
  const accepted = Object.fromEntries(names.map(name => [name, name === 'root' ? 'active' : 'accepted']));
  const line = [...shape === 'hierarchy' ? ['manager'] : [], names.find(name => ids[name] === work.worker)];
  assert.deepEqual(await lineStatus(db, ids, names), accepted);
  const limit = Number((await contract(db, work.contract)).token_limit);
  assert.equal(await remaining(db, work.worker), 0, 'no call of the work fits a line whose work was accepted');
  assert.equal((await tick(db)).action, 'lifecycle', 'nothing waits for a decision');
  const flags = await decisionFlags(db, ids);

  const claim = await claimAssignment(db);
  assert.equal(claim?.job.id, work.job, 'the claim admits the contracted work');
  assert.deepEqual(await lineStatus(db, ids, names), {...accepted, ...Object.fromEntries(line.map(name => [name, 'active']))},
    'the line of the work, not the rest of the component');
  for (const name of line) assert.deepEqual(await cleared(db, ids[name]), ['active', null, null], 'accepted again only after a new submission');
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data), [{managerId: ids.manager, missionId: work.mission,
    work: [{assignmentId: work.job, reason: 'claimed_assignment', workerId: work.worker}],
    nodes: [{nodeId: work.worker, kind: 'worker', priorStatus: 'accepted', submissionCleared: false},
      ...shape === 'hierarchy' ? [{nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}] : []], paidInference: 0}]);
  assert.deepEqual(await decisionFlags(db, ids), flags, 'nobody is asked');
  assert.equal((await capacity(db, claim)).remainingTokens, limit, "the work is admitted with its contract's remainder");

  // Its calls are admitted within its contract, and it completes.
  await settleCall(db, await reserveCall(db, claim, 'fixture:routing', 3994), 1820, 'routing');
  await settleCall(db, await reserveCall(db, claim, 'fixture:execution', 12000), 11000, 'execution');
  assert.equal((await capacity(db, claim)).remainingTokens, limit - 3994 - 12000);
  await completeJob(db, claim, result);
  assert.equal((await missionState(db, work.mission)).status, 'completed');
  const next = await tick(db);
  assert.equal(next.action, 'wait', 'nothing stops by name');
  assert.equal(next.schedule.nodeId, ids.manager, 'the outcome reaches the manager of the work, which accepts its worker again');
  assert.equal((await project(db, ids.project)).status, 'running');
  assert.deepEqual(await events(db, ids.project, 'block'), []);
  assert.equal((await events(db, ids.project, LINE)).length, 1, 'reactivated once');
}
for (const [shape, phase] of [['hierarchy', 'assessment'], ['hierarchy', 'research'], ['direct', 'research']]) {
  test(`contracted work yet to run on an accepted line has the line reactivated by its claim, and runs within its contract (${shape}, ${phase})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: null});
    if (phase === 'research') await beforeScope(db, ids);
    await acceptOrganization(db, ids);
    const work = phase === 'research' ? await researchWork(db, ids) : await addLifecycle(db, ids, 'pending');
    await claimedOnAcceptedLine(db, ids, shape, {mission: work.mission, job: work.job ?? work.review, contract: work.contract, worker: ids.reviewer},
      phase === 'research' ? {output: 'Cited rule evidence'} : APPROVED);
  });
}

// Every phase and role of contracted lifecycle work. The release contracts plan, work, compose, review and revise
// assignments in research, specification and assessment: planning, composition and revision to the implementation
// worker, review and research to the independent reviewer, each under a contract of its own role. The claim of each, yet
// to run on an accepted line, reactivates the line first; work its claim did not reactivate would be admitted with
// nothing remaining, every call of it refused, and the project stopped by name.
const LIFECYCLE_PHASES = ['research', 'specification', 'assessment'];
// role: the worker the release gives it, its job key and the capability of its contract.
const LIFECYCLE_ROLES = {plan: ['developer', 'plan', 'analysis'], work: ['reviewer', 'sources', 'research'],
  compose: ['developer', 'compose', 'writing'], review: ['reviewer', 'review', 'analysis'], revise: ['developer', 'revision', 'analysis']};
// A running lifecycle mission of the given phase with one queued assignment of the given role, or that assignment added
// to the given mission, bound to its worker and contracted by the manager within the phase's scope, as the manager's
// governed commissioning records it.
async function lifecycleWork(db, ids, phase, role, into = null) {
  const [worker, key, capability] = LIFECYCLE_ROLES[role];
  const mission = into ?? await scalar(db, 'select gen_random_uuid() id'), job = await scalar(db, 'select gen_random_uuid() id');
  const others = into ? Number(await scalar(db, 'select count(*) n from public.mission_assignments where mission_id=$1', [into])) : 0;
  const instruction = `Do the ${role} assignment of the ${phase}.`, deadline = new Date(Date.now() + 3600e3).toISOString();
  const smart = {capability, objective: `The ${phase} ${role}`, instruction, deliverable: `The ${role} result`,
    acceptance: [{criterion: 'The result answers the assignment', evidence: 'One cited check'}], paths: [],
    inventory: [{item: 'The saved evidence', contextChars: 2000}], parentObjective: ids.managerObjective,
    estimate: {basis: 'declared_inventory', tokens: 20000, seconds: 900, rationale: 'One bounded assignment.', uncertainty: 'Low.'},
    tokens: 40000, deadline, maxAssignments: 1};
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    if (!into) await db.query(`insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,created_at)
      values($1,$2,(select jsonb_agg(to_jsonb(a)) from public.managed_agents a where a.id=$4),'running',60000,now()+interval '1 hour',$3,$5,
       now()-interval '10 minutes')`, [mission, 'The ' + phase + ' of the game', ids.project, ids.agents[worker], phase]);
    await db.query(`insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,payload,dependencies,status,attempts,created_at)
      values($1,$2,$3,$4,$5,$6,$7,'{}','queued',0,now()-interval '5 minutes')`,
    [job, mission, others ? `${key}_${others + 1}` : key, role, ids.agents[worker], instruction, JSON.stringify(role === 'work' ? {capability} : {})]);
    await db.query(`insert into public.project_organization_assignments(assignment_id,node_id,contract_hash)
      select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex') from public.project_organization_nodes n where n.id=$2`,
    [job, ids[worker]]);
    await db.query(`insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,
      parent_hash,agent_version,token_limit,deadline,max_assignments) values($1,$2,$3,$4,$5,$6,$7,$8,encode(sha256(convert_to($9::text,'UTF8')),'hex'),1,40000,$10,1)`,
    [ids.project, ids.manager, ids[worker], ids.decisionJob, job, role, JSON.stringify(smart), phase === 'assessment' ? ids.scope : null,
      ids.managerObjective, deadline]);
    await db.query('update public.work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return {mission, job, role, worker: ids[worker], contract: (await one(db, 'select id from public.project_worker_contracts where target_assignment=$1', [job])).id};
}
for (const phase of LIFECYCLE_PHASES) {
  for (const role of Object.keys(LIFECYCLE_ROLES)) {
    test(`a contracted ${role} assignment yet to run in ${phase} on an accepted line has the line reactivated by its claim, and runs within its contract`, async () => {
      const db = await release.fresh();
      const ids = await seed(db, {shape: 'hierarchy', state: null});
      if (phase !== 'assessment') await beforeScope(db, ids, phase);
      await acceptOrganization(db, ids);
      await claimedOnAcceptedLine(db, ids, 'hierarchy', await lifecycleWork(db, ids, phase, role), role === 'review' ? APPROVED : {output: `The ${role} result`});
    });
  }
}

// Failed contracted work of every phase and role reaches the manager of its contract. A request refused at admission is
// corrected with its measured shortfall wherever the release measures one (planning, composition, review and revision
// in every phase, research work in research); a failure whose calls are all settled has its one rerun, and a failure
// after it stops the project by name in its phase. Work a predicate left out would instead stop the project by name
// with no manager asked.
for (const phase of LIFECYCLE_PHASES) {
  for (const role of Object.keys(LIFECYCLE_ROLES)) {
    const corrected = role !== 'work' || phase === 'research';
    test(`a failed contracted ${role} assignment in ${phase} is decided by the manager of its contract: ${corrected ? 'its correction, then its one rerun' : 'its one rerun'}, then a named stop`, async () => {
      const db = await release.fresh();
      const ids = await seed(db, {shape: 'hierarchy', state: null});
      if (phase !== 'assessment') await beforeScope(db, ids, phase);
      const work = await lifecycleWork(db, ids, phase, role);
      if (corrected) {
        const correction = await refusedAtAdmission(db, ids, work);
        assert.deepEqual(correction?.resources, {tokens: 57988, estimatedTokens: 50000, deadline: (await contract(db, work.contract)).contract.deadline},
          'the settled routing usage is kept and the refused request is reserved');
        assert.deepEqual(await attentionOf(db, work.mission), [{manager_id: ids.manager, assignment_id: work.job, reason: 'resource_correction'}]);
        const asked = await tick(db);
        assert.equal(asked.action, 'wait', 'no named stop: the correction is its manager\'s decision');
        assert.equal(asked.schedule.nodeId, ids.manager, 'the manager of the contract decides the correction');
        await decide(db, [await measuredCorrection(db, correction)]);
        assert.equal(Number((await contract(db, work.contract)).token_limit), 57988);
        assert.equal((await jobState(db, work.job)).status, 'queued');
        assert.equal((await tick(db)).action, 'lifecycle');
      }
      // The assignment runs, and fails after its calls are settled: the manager of its contract reruns it once.
      const claim = await claimAssignment(db);
      assert.equal(claim?.job.id, work.job, `the claim admits the contracted ${role}`);
      await settleCall(db, await reserveCall(db, claim, 'fixture:routing', 3994), 1820, 'routing');
      await failJob(db, work.job, work.mission, `Provider returned an incomplete response for the ${role}.`);
      assert.deepEqual(await attentionOf(db, work.mission), [{manager_id: ids.manager, assignment_id: work.job, reason: 'lifecycle_rerun'}]);
      const asked = await tick(db);
      assert.equal(asked.action, 'wait', 'no named stop: the rerun is its manager\'s decision');
      assert.equal(asked.schedule.nodeId, ids.manager, 'the manager of the contract decides the rerun');
      await decide(db, [await amendment(db, work.contract, work.job)]);
      assert.equal((await events(db, ids.project, 'worker_resource_amended')).filter(e => e.data.kind === 'lifecycle-rerun-v1').length, 1);
      assert.equal((await jobState(db, work.job)).status, 'queued');
      assert.equal((await tick(db)).action, 'lifecycle');
      assert.equal((await claimAssignment(db))?.job.id, work.job, 'the rerun runs');
      assert.deepEqual(await events(db, ids.project, 'block'), []);
      // Its one rerun is used: a second failure stops by name, and its manager is not asked again.
      await failJob(db, work.job, work.mission, `The rerun of the ${role} also failed.`);
      const stop = await tick(db);
      assert.equal(stop.action, 'block');
      assert.equal(stop.detail, `The ${phase} worker failed before its result could be verified: The rerun of the ${role} also failed.${JOB_STOP_END}`);
      assert.equal((await sessions(db, ids)).length, corrected ? 2 : 1, 'no session after the one bounded rerun');
      assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
    });
  }
}

// Parallel work of one lifecycle mission can fail together: two contracted research assignments run at once, and each
// fails, after its calls are settled or with a request refused at admission. Each is decided by the manager of its
// contract. A decision about one runs the mission again while the other is still failed, so the other is decided while
// the mission runs: in the same session, or in the next one, which its manager is asked for at once, before any claim.
const REASON = {rerun: 'lifecycle_rerun', correction: 'resource_correction'};
async function failedTogether(db, ids, kind) {
  const first = await lifecycleWork(db, ids, 'research', 'work');
  const works = [first, await lifecycleWork(db, ids, 'research', 'work', first.mission)];
  const claims = [await claimAssignment(db), await claimAssignment(db)];
  assert.deepEqual(claims.map(c => c?.job.id), works.map(w => w.job), 'both assignments run at once');
  const remainder = [];
  for (const claim of claims) {
    await settleCall(db, await reserveCall(db, claim, 'fixture:routing', 3994), 1820, 'routing');
    if (kind === 'correction') await assert.rejects(reserveCall(db, claim, 'fixture:execution', REQUESTED), /SMART cumulative token authority exhausted/);
    remainder.push((await capacity(db, claim)).remainingTokens);
  }
  for (const [index, work] of works.entries()) {
    if (kind === 'correction') await failJob(db, work.job, work.mission, DENIED, denied(work.role, remainder[index]));
    else await failJob(db, work.job, work.mission, 'Provider returned an incomplete response for the work.');
  }
  return works;
}
const waiting = async (db, mission) => (await attentionOf(db, mission)).sort((a, b) => a.assignment_id.localeCompare(b.assignment_id));
const listed = (ids, works, kind) => works.map(w => ({manager_id: ids.manager, assignment_id: w.job, reason: REASON[kind]}))
  .sort((a, b) => a.assignment_id.localeCompare(b.assignment_id));
async function decision(db, work, kind) {
  if (kind === 'rerun') return amendment(db, work.contract, work.job);
  return measuredCorrection(db, await scalar(db, 'select public.project_worker_request_correction($1) c', [work.job]));
}
for (const kind of Object.keys(REASON)) {
  for (const together of [true, false]) {
    test(`two failed contracted assignments of one lifecycle mission are decided by the manager of their contracts ${together ? 'in one session' : 'one after the other'} (${kind})`, async () => {
      const db = await release.fresh();
      const ids = await seed(db, {shape: 'hierarchy', state: null});
      await beforeScope(db, ids);
      const works = await failedTogether(db, ids, kind), [first, second] = works;
      assert.deepEqual(await waiting(db, first.mission), listed(ids, works, kind));
      const asked = await tick(db);
      assert.equal(asked.action, 'wait', 'no named stop: both are their manager\'s decision');
      assert.equal(asked.schedule.nodeId, ids.manager);
      if (together) await decide(db, [await decision(db, first, kind), await decision(db, second, kind)]);
      else {
        await decide(db, [await decision(db, first, kind)]);
        assert.equal((await missionState(db, first.mission)).status, 'running', 'the decision runs the mission again');
        assert.equal((await jobState(db, second.job)).status, 'failed');
        assert.deepEqual(await waiting(db, first.mission), listed(ids, [second], kind), 'the other still waits for its manager');
        const next = await tick(db);
        assert.equal(next.action, 'wait', 'its manager is asked at once, before any claim');
        assert.equal(next.schedule.nodeId, ids.manager);
        await decide(db, [await decision(db, second, kind)]);
      }
      for (const work of works) assert.equal((await jobState(db, work.job)).status, 'queued');
      assert.equal((await missionState(db, first.mission)).status, 'running');
      assert.equal((await events(db, ids.project, 'worker_resource_amended')).filter(e => e.data.kind === 'lifecycle-rerun-v1').length,
        kind === 'rerun' ? 2 : 0, 'each rerun is recorded as the one rerun of its assignment');
      assert.equal((await tick(db)).action, 'lifecycle');
      assert.deepEqual([(await claimAssignment(db))?.job.id, (await claimAssignment(db))?.job.id], works.map(w => w.job), 'both run again');
      assert.deepEqual(await events(db, ids.project, 'block'), []);
    });
  }
}

// A lifecycle mission of every phase whose window runs out before its work runs is stopped by the claim's housekeeping,
// and reopened by its manager's governed amendment of that work.
for (const phase of LIFECYCLE_PHASES) {
  test(`${phase === 'assessment' ? 'an' : 'a'} ${phase} mission stopped by its own window is reopened by its manager's governed amendment`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy', state: null});
    if (phase !== 'assessment') await beforeScope(db, ids, phase);
    const work = await lifecycleWork(db, ids, phase, 'review');
    await stored(db, "update public.agent_missions set deadline=now()-interval '1 minute' where id=$1", [work.mission]);
    assert.equal(await claimAssignment(db), null, 'nothing of a mission past its window is claimed');
    assert.deepEqual(await missionState(db, work.mission), {status: 'blocked', detail: 'Mission deadline reached. Inspect partial results; no new work will start.'});
    assert.deepEqual(await attentionOf(db, work.mission), [{manager_id: ids.manager, assignment_id: work.job, reason: 'expired_window'}]);
    const asked = await tick(db);
    assert.equal(asked.action, 'wait', 'no named stop: the window is its manager\'s decision');
    assert.equal(asked.schedule.nodeId, ids.manager);
    await decide(db, [await amendment(db, work.contract, work.job)]);
    assert.equal((await missionState(db, work.mission)).status, 'running');
    assert.deepEqual((await events(db, ids.project, 'mission_window_reopened')).map(e => e.data.missionId), [work.mission]);
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal((await claimAssignment(db))?.job.id, work.job, 'its work runs');
  });
}

// A reopened final package is decided by its manager, in its own session or by the work that session commissions. While
// either runs as the project's mission, the scheduler neither stops the project nor starts the repair, even when no
// bounded repair remains meanwhile; it decides once the lifecycle mission is the project's mission again.
async function commissionedWork(db, ids) {
  const mission = await scalar(db, 'select gen_random_uuid() id'), previous = (await project(db, ids.project)).active_mission_id;
  await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,project_id,project_kind,project_evidence)
    values($1,'Investigate the failed check',(select jsonb_agg(to_jsonb(a)) from public.managed_agents a where a.id=$3),'running',60000,
     now()+interval '1 hour',$2,'organization_work',jsonb_build_object('organizationNodeId',$4::text,'previousMissionId',$5::text,
     'approvedScopeHash',(select approved_hash from public.work_projects where id=$2)))`, [mission, ids.project, ids.agents.reviewer, ids.reviewer, previous]);
  await stored(db, `insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,mission_id,status)
    values($1,$2,coalesce((select d.id from public.project_organization_decisions d where d.node_id=$3 order by d.created_at desc limit 1),gen_random_uuid()),
     'analysis','Investigate the failed check',$4,'running')`, [ids.project, ids.reviewer, ids.manager, mission]);
  await stored(db, 'update public.work_projects set active_mission_id=$2 where id=$1', [ids.project, mission]);
  return mission;
}
for (const running of ['management', 'organization_work']) {
  test(`a reopened final package waits while ${running === 'management' ? "its manager's session" : 'the work its manager commissioned'} runs, and stops by name after it once no repair remains`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy'});
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'the reopen asks the package manager');
    let work = null;
    if (running === 'organization_work') {
      await decide(db, [{action: 'ready'}]);
      work = await commissionedWork(db, ids);
    }
    await stored(db, 'update public.project_work_packages set max_attempts=1 where id=$1', [ids.package]);
    const during = await tick(db);
    assert.equal(during.action, 'wait', 'nothing is decided about the package while the mission runs');
    assert.equal((await project(db, ids.project)).status, 'running');
    assert.deepEqual(await events(db, ids.project, 'package_repair_unavailable'), []);
    assert.equal((await pkg(db, ids.package)).status, 'rejected');
    if (work) {
      await stored(db, "update public.agent_missions set status='completed' where id=$1", [work]);
      assert.equal((await tick(db)).action, 'wait', 'the completed work returns the project to its lifecycle mission');
    } else await decide(db, [{action: 'ready'}]);
    const after = await tick(db);
    assert.equal(after.action, 'block');
    assert.equal(after.detail, UNAVAILABLE + 'the package attempt limit is reached' + RETAINED);
  });
}

// The same state without the reactivation by the claim, exactly as the release decides it: the claim admits the review,
// the call guard refuses each of its calls, mission_call_capacity leaves nothing, so lib/missions/model.ts cannot try
// another model, and the job fails as an admission denial that neither its rerun nor a correction can decide: the
// project stops by name, the owner's resume is refused, and the manager never decides.
test('without the reactivation by its claim, contracted work yet to run on an accepted line has every call refused and stops the project by name', async () => {
  const db = await release.fresh();
  // The release's own admission of a claimed assignment, without the reactivation this change adds to it.
  const guard = await scalar(db, "select pg_get_functiondef('public.project_smart_assignment_guard()'::regprocedure) d");
  assert.ok(guard.includes('perform public.project_org_claim_line(new.id);'));
  await db.query(guard.replace('perform public.project_org_claim_line(new.id);', ''));
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  const names = ['root', 'manager', 'developer', 'reviewer'];
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review, 'the release admits the claim of an accepted worker');
  assert.deepEqual(await lineStatus(db, ids, names), {root: 'active', manager: 'accepted', developer: 'accepted', reviewer: 'accepted'});
  for (const [model, tokens] of [['fixture:routing', 3994], ['fixture:execution', 20000]]) {
    await assert.rejects(reserveCall(db, claim, model, tokens), {message: 'Delegated resource authority exhausted'});
  }
  assert.equal(await scalar(db, 'select count(*)::int n from public.mission_calls where job_id=$1', [claim.job.id]), 0, 'no call');
  const denial = await admissionDenial(db, claim, 20000, {nativeAdmission: 'delegated_resource'});
  assert.equal(denial.name, 'MissionAdmissionError');
  assert.equal(denial.message, 'Model request requires 20000 reserved tokens; 0 remain in the authorized allowance.');
  assert.equal(denial.capacity.authorized, true);
  assert.equal(denial.capacity.remainingTokens, 0, 'nothing remaining');
  assert.equal(denial.canTryAlternative, false, 'no other model may be tried');
  // lib/missions/model.ts turns the refusal into the job's failure, and lib/missions/worker.ts commits it.
  await failJob(db, claim.job.id, claim.mission.id, denial.message, {admissionDenied: true, requestedTokens: denial.requestedTokens,
    remainingTokens: denial.capacity.remainingTokens, admissionDiagnostic: denial.admissionDiagnostic, attemptedModels: ['fixture:execution'],
    detail: denial.message, diagnostic: {stage: 'review', errorType: 'MissionModelFailure', acceptedIssue: false}});
  assert.equal(await scalar(db, 'select public.project_worker_request_correction($1) c', [claim.job.id]), null, 'nothing to correct');
  assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [], 'nor to rerun');
  const first = await tick(db);
  assert.equal(first.action, 'block');
  assert.equal(first.detail, JOB_STOP + denial.message + JOB_STOP_END);
  assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'lifecycle_job_failed');
  await assert.rejects(db.query("select public.control_work_project($1,$2,$3,'resume')", [ids.project, ids.actor, ids.chat]), /This milestone is blocked or expired/);
  assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.root],
    'the sessions that accepted the organization, and no other: the manager never decides');
  assert.deepEqual(await lineStatus(db, ids, names), {root: 'active', manager: 'accepted', developer: 'accepted', reviewer: 'accepted'});
});

// Work yet to run of an accepted component whose request does not fit its own contract is refused for what remains of
// that contract, within the line its claim reactivated, and the manager of its contract corrects it there.
test('work yet to run of an accepted component refused at model-request admission is corrected by its manager within the line its claim reactivated', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  const correction = await refusedAtAdmission(db, ids);
  assert.deepEqual(correction.resources, {tokens: 57988, estimatedTokens: 50000, deadline: (await contract(db, ids.lifecycle.contract)).contract.deadline});
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => [e.data.work, e.data.nodes.map(n => n.nodeId)]),
    [[[{assignmentId: ids.lifecycle.review, reason: 'claimed_assignment', workerId: ids.reviewer}], [ids.reviewer, ids.manager]]]);
  assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [{manager_id: ids.manager, assignment_id: ids.lifecycle.review, reason: 'resource_correction'}]);
  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager, 'the manager of the contract decides the correction');
  assert.equal((await events(db, ids.project, LINE)).length, 1, 'its line is active: the manager is only flagged');
  assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not asked');
  const stage = await managementStage(db, ids.project);
  assert.deepEqual(stage.resource.map(s => [s.assignmentId, Boolean(s.corrected)]), [[ids.lifecycle.review, true]]);
  await decide(db, stage.correct(correction.resources));
  assert.equal(Number((await contract(db, ids.lifecycle.contract)).token_limit), 57988);
  assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review, 'the corrected review runs again under its amended contract');
  assert.equal((await capacity(db, claim)).remainingTokens, 57988 - 3994, 'and its refused request now fits');
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.root, ids.manager]);
});

// The exclusions of listed work hold for work yet to run. A reporting line with a node past its own deadline can hold
// no window: its calls would be refused by that node, so no session or claim is spent on it. Its line is not
// reactivated, its claim is refused with the window reason, and the project stops by name before any session. A
// worker past its own deadline is refused by the release's SMART admission as well; the window is measured first, so
// the work is not returned to a manager that could not correct it. Work yet to run is what the claim takes up: queued,
// or a review that waits between its source checks.
for (const [what, late] of [['manager', ids => ids.manager], ['Functional Director above its manager', ids => ids.director],
  ['worker', ids => ids.reviewer]]) {
  for (const status of ['queued', 'waiting_external']) test(`contracted work yet to run on an accepted line whose ${what} is past its own deadline is not claimed and stops by name (${status})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy', state: null});
    ids.director = await functionalDirector(db, ids);
    await acceptOrganization(db, ids);
    await addLifecycle(db, ids, 'pending');
    if (status !== 'queued') await stored(db, 'update public.mission_assignments set status=$2,attempts=1,result=$3::jsonb where id=$1',
      [ids.lifecycle.review, status, JSON.stringify({sourceChecks: {key: 'saved', checks: []}})]);
    await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [late(ids)]);
    const names = ['root', 'director', 'manager', 'developer', 'reviewer'], before = await lineStatus(db, ids, names);
    assert.equal(await claimAssignment(db), null, 'the claim is refused');
    assert.deepEqual((await events(db, ids.project, 'assignment_admission_refused')).map(e => e.data.reason), [WINDOW + '0']);
    assert.deepEqual(await events(db, ids.project, 'assignment_returned_to_manager'), [], 'nothing is returned to its manager');
    assert.equal((await jobState(db, ids.lifecycle.review)).status, status);
    assert.deepEqual(await lineStatus(db, ids, names), before, 'no line is reactivated');
    assert.deepEqual(await events(db, ids.project, LINE), []);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.match(first.detail, WINDOW_STOP);
    assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'window_unavailable');
    assert.equal((await sessions(db, ids)).length, 3, 'no session beyond those that accepted the organization');
    assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'window_unavailable', reason: NAMED_WAIT});
    assert.deepEqual(await lineStatus(db, ids, names), before);
  });
}

// Listed work the same way: a line with a node above the manager past its own deadline would reactivate a manager
// whose every call that node refuses, so that its sessions fail and the release escalates to a parent that cannot be
// asked. The work is offered to nobody and the project stops by name.
test('lifecycle work of an accepted component whose Functional Director is past its own deadline is offered to nobody and stops by name', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'failed');
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.director]);
  const names = ['root', 'director', 'manager', 'developer', 'reviewer'], before = await lineStatus(db, ids, names);
  const first = await tick(db);
  assert.equal(first.action, 'block');
  assert.match(first.detail, WINDOW_STOP);
  assert.equal((await sessions(db, ids)).length, 3, 'nobody is asked');
  assert.deepEqual(await lineStatus(db, ids, names), before, 'no line is reactivated for work offered to nobody');
  assert.deepEqual(await events(db, ids.project, LINE), []);
  assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'window_unavailable');
});

// A manager whose sessions failed twice is not asked again, and the release escalates to its parent. Its work yet to run
// on a line with an accepted node waits for the parent's decision, which the scheduler serves first, while the mission
// runs; once the parent has decided, the work's claim reactivates its line and the work runs.
test("contracted work yet to run whose manager's sessions failed twice waits for the parent the release escalated to, then runs", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const work = await priorWork(db, ids, [ids.reviewer]);
  // The manager accepts the reviewer on its completed work; then two of its sessions fail.
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await decide(db, [{action: 'certify', nodeId: ids.reviewer, assignmentId: work[ids.reviewer],
    checks: passedChecks((await node(db, ids.reviewer)).acceptance, work[ids.reviewer])}]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  for (const round of [1, 2]) {
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal((await tick(db)).action, 'wait', 'the failed session ' + round + ' is recorded');
  }
  const [exception] = (await db.query("select id,owner_id from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  assert.equal(exception.owner_id, ids.root, "the release escalates to the manager's parent");
  assert.equal((await node(db, ids.root)).decision_needed, true);

  await addLifecycle(db, ids, 'pending');
  assert.equal((await node(db, ids.reviewer)).status, 'accepted');
  assert.equal(await claimAssignment(db), null, 'the work waits for the parent');
  assert.deepEqual((await events(db, ids.project, 'assignment_admission_refused')).map(e => e.data.reason),
    ["Lifecycle work waits for the decision of the parent its manager's failed sessions were escalated to"]);
  assert.equal((await node(db, ids.reviewer)).status, 'accepted', 'its line is not reactivated yet');
  const asked = await tick(db);
  assert.equal(asked.schedule.nodeId, ids.root, 'the parent the release escalated to decides first, while the mission runs');
  assert.equal((await node(db, ids.manager)).decision_needed, false, 'the manager is not asked again');
  await decide(db, [{action: 'escalate', exceptionId: exception.id}]);
  assert.equal(await scalar(db, 'select status from public.project_organization_exceptions where id=$1', [exception.id]), 'owner_required');

  // Five minutes later the release offers the work again: its claim reactivates the line, and the work runs.
  await stored(db, 'update public.mission_assignments set available_at=now() where id=$1', [ids.lifecycle.review]);
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review);
  assert.equal((await node(db, ids.reviewer)).status, 'active');
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => [e.data.work.map(w => w.reason), e.data.nodes.map(n => n.nodeId)]),
    [[['claimed_assignment'], [ids.reviewer]]]);
  assert.equal((await capacity(db, claim)).remainingTokens, 40000);
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.manager, ids.manager, ids.root]);
  assert.deepEqual(await events(db, ids.project, 'block'), []);
});

// The parent the release escalated to may be a Functional Director: the scheduler serves it first while the mission
// runs, and the Project Director is not asked about the assessment meanwhile, since the outcome is that parent's.
test("work yet to run of a manager whose sessions failed twice waits for its Functional Director, and the Project Director is not asked meanwhile", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  const work = await priorWork(db, ids, [ids.reviewer]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await decide(db, [{action: 'certify', nodeId: ids.reviewer, assignmentId: work[ids.reviewer],
    checks: passedChecks((await node(db, ids.reviewer)).acceptance, work[ids.reviewer])}]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  for (const round of [1, 2]) {
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal((await tick(db)).action, 'wait');
  }
  const [exception] = (await db.query("select id,owner_id from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  assert.equal(exception.owner_id, ids.director, "the release escalates to the manager's parent");
  await addLifecycle(db, ids, 'pending');
  assert.equal(await claimAssignment(db), null, 'the work waits for the director');
  const asked = await tick(db);
  assert.equal(asked.schedule.nodeId, ids.director, 'the director decides first, while the mission runs');
  assert.equal((await node(db, ids.root)).decision_needed, false, 'the Project Director is not asked about an outcome its director decides');
  await decide(db, [{action: 'escalate', exceptionId: exception.id}]);
  await stored(db, 'update public.mission_assignments set available_at=now() where id=$1', [ids.lifecycle.review]);
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review, 'once the director has decided, the claim reactivates the line and the work runs');
  assert.deepEqual(await lineStatus(db, ids, ['director', 'manager', 'reviewer']), {director: 'active', manager: 'active', reviewer: 'active'});
  assert.equal((await capacity(db, claim)).remainingTokens, 40000);
});

// The parent's decision is waited for only while that parent can be asked. The state of this test is built directly,
// as the release leaves it when a manager was reactivated alone (project_smart_pending, project_package_settlement)
// below a Functional Director that stays accepted: the manager's sessions fail twice, and the release escalates to the
// director, which keeps its decision flag but is asked only while it is active. The claim of the manager's work yet to
// run does not wait for it: it reactivates the line, the director with it, which keeps the decision escalated to it.
test("work yet to run of a manager whose sessions failed twice is not held for an accepted parent that cannot be asked", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  const work = await priorWork(db, ids, [ids.reviewer]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await decide(db, [{action: 'certify', nodeId: ids.reviewer, assignmentId: work[ids.reviewer],
    checks: passedChecks((await node(db, ids.reviewer)).acceptance, work[ids.reviewer])}]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  for (const round of [1, 2]) {
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal((await tick(db)).action, 'wait');
  }
  const [exception] = (await db.query("select id,owner_id,status from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  assert.equal(exception.owner_id, ids.director, "the release escalates to the manager's parent");
  await stored(db, `update public.project_organization_nodes set status='accepted',evidence=jsonb_build_object('acceptedBy',parent_id)
    where id=$1`, [ids.director]);
  assert.equal((await node(db, ids.director)).decision_needed, true);
  await addLifecycle(db, ids, 'pending');
  const claim = await claimAssignment(db);
  assert.equal(claim?.job.id, ids.lifecycle.review, 'the work is not held for a parent that cannot be asked');
  assert.deepEqual(await lineStatus(db, ids, ['director', 'manager', 'reviewer']), {director: 'active', manager: 'active', reviewer: 'active'});
  assert.equal((await node(db, ids.director)).decision_needed, true, 'the director keeps the decision escalated to it');
  assert.equal(await scalar(db, 'select status from public.project_organization_exceptions where id=$1', [exception.id]), exception.status);
  assert.equal((await capacity(db, claim)).remainingTokens, 40000);
  assert.deepEqual(await events(db, ids.project, 'assignment_admission_refused'), []);
});

// Every node of the line is reactivated by the claim, a Functional Director above the manager included.
test('an accepted Functional Director above the manager is reactivated by the claim of work yet to run, with the line of the work', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  const all = ['root', 'director', 'manager', 'developer', 'reviewer'];
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review);
  assert.deepEqual(await lineStatus(db, ids, all), {root: 'active', director: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
  for (const id of [ids.director, ids.manager, ids.reviewer]) assert.deepEqual(await cleared(db, id), ['active', null, null]);
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data.nodes), [[
    {nodeId: ids.reviewer, kind: 'worker', priorStatus: 'accepted', submissionCleared: false},
    {nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true},
    {nodeId: ids.director, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}]]);
  assert.equal((await capacity(db, claim)).remainingTokens, 40000, "the work is admitted with its contract's remainder");
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.director, ids.root], 'nobody is asked');
});

// A director above a line that is otherwise active. The state of this test is built directly, as the release leaves
// it: project_smart_pending reactivates the leader of uncontracted work alone, keeping its evidence, and so does
// project_package_settlement for a package's manager, while a manager's own decision about a node that reports to it
// (reject, amend) reactivates only that node. So a Functional Director can stay accepted above an active manager and
// an active worker. Their work is still bounded by the director's remaining authority, none while it is not active,
// so the claim reactivates the line from the node it finds accepted, whichever node of the line that is.
test('an accepted Functional Director above an active manager and worker is reactivated by the claim of their work yet to run', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  await stored(db, "update public.project_organization_nodes set status='active',completion_submission=null where id=$1", [ids.manager]);
  await stored(db, "update public.project_organization_nodes set status='active',evidence=null where id=$1", [ids.reviewer]);
  const all = ['root', 'director', 'manager', 'developer', 'reviewer'];
  assert.deepEqual(await lineStatus(db, ids, all), {root: 'active', director: 'accepted', manager: 'active', developer: 'accepted', reviewer: 'active'});
  assert.equal(await remaining(db, ids.reviewer), 0, 'the accepted director leaves the work nothing');
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review);
  assert.deepEqual(await lineStatus(db, ids, all), {root: 'active', director: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
  for (const id of [ids.director, ids.manager]) assert.deepEqual(await cleared(db, id), ['active', null, null]);
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data.nodes), [[
    {nodeId: ids.manager, kind: 'manager', priorStatus: 'active', submissionCleared: false},
    {nodeId: ids.director, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}]]);
  assert.equal((await capacity(db, claim)).remainingTokens, 40000, "the work is admitted with its contract's remainder");
});

// A second contracted review of the lifecycle mission, for the given worker, as the fixture records the first.
async function secondReview(db, ids, worker) {
  const job = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,created_at)
    select $1,$2,'second_review','review',n.agent_id,j.instruction,array['compose'],'queued',0,j.created_at from public.project_organization_nodes n,
     public.mission_assignments j where n.id=$3 and j.id=$4`, [job, ids.lifecycle.mission, worker, ids.lifecycle.review]);
  await stored(db, `insert into public.project_organization_assignments(assignment_id,node_id,contract_hash)
    select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex') from public.project_organization_nodes n where n.id=$2`, [job, worker]);
  await stored(db, `insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,
    parent_hash,agent_version,token_limit,deadline,max_assignments) select project_id,manager_id,$2,decision_assignment,$1,role,contract,scope_hash,parent_hash,
    agent_version,token_limit,deadline,max_assignments from public.project_worker_contracts where id=$3`, [job, worker, ids.lifecycle.contract]);
  return job;
}

// The named stop of work yet to run waits for the rest of its mission: while an assignment of the mission runs, or other
// work of it on such a line can still run, the project is not stopped.
test('work yet to run that no deadline can hold stops the project by name only once nothing else of its mission runs or can run', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  const second = await secondReview(db, ids, ids.developer);
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.developer]);
  // The compose assignment the reviews depend on is still running.
  await stored(db, "update public.mission_assignments set status='running',lease=gen_random_uuid(),lease_until=now()+interval '5 minutes' where id=$1", [ids.lifecycle.compose]);
  assert.equal((await tick(db)).action, 'lifecycle', 'an assignment of the mission runs');
  await stored(db, "update public.mission_assignments set status='completed',lease=null,lease_until=null where id=$1", [ids.lifecycle.compose]);
  assert.equal((await tick(db)).action, 'lifecycle', "the reviewer's work can still run");
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review, "the reviewer's work runs; the developer's is not claimed");
  assert.equal((await jobState(db, second)).status, 'queued');
  assert.equal((await tick(db)).action, 'lifecycle', "while the reviewer's work runs, the project is not stopped");
  await completeJob(db, claim, APPROVED);
  const stop = await tick(db);
  assert.equal(stop.action, 'block', 'nothing else of the mission runs or can run');
  assert.match(stop.detail, WINDOW_STOP);
  assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'window_unavailable');
  assert.equal((await node(db, ids.developer)).status, 'accepted', 'the line no deadline can hold is not reactivated');
});

// Work yet to run is held for its claim only while its mission runs: a stopped mission is decided by what stopped it.
// A failed job that can be neither rerun nor corrected stops the project by its own failure, as before, while other
// contracted work of the stopped mission waits on an accepted line that no deadline can hold.
test('a stopped lifecycle mission stops by its failed job, not by its work yet to run on an accepted line', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'pending');
  const second = await secondReview(db, ids, ids.developer);
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.developer]);
  assert.equal((await tick(db)).action, 'lifecycle');
  const claim = await claimAssignment(db);
  assert.equal(claim.job.id, ids.lifecycle.review);
  // The provider never resolved the outcome of the review: it can be neither rerun nor corrected.
  const detail = 'The provider outcome of the review was never resolved.';
  await failJob(db, ids.lifecycle.review, ids.lifecycle.mission, detail, {detail, providerOutcomeUnresolved: true});
  const stop = await tick(db);
  assert.equal(stop.action, 'block');
  assert.equal(stop.detail, JOB_STOP + detail + JOB_STOP_END);
  assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'lifecycle_job_failed');
  assert.equal((await jobState(db, second)).status, 'queued');
  assert.equal((await node(db, ids.developer)).status, 'accepted', 'its line is not reactivated');
  assert.equal((await sessions(db, ids)).length, 2, 'no session beyond those that accepted the organization');
});

// H3. A parent asked about its manager's component submission keeps that request when a reactivation clears the
// submission. The state is built directly: the manager's batch that accepts its workers and submits its component is
// committed before the research mission is opened, and the parent's session is not served before the mission runs. The
// claim of the reviewer's research clears the submission. When the work completes, the manager is asked first: when it
// submits its component again, the parent's one session decides the new submission; when it does not, the parent has one
// session in which nothing of the cleared submission is left to decide, which completes, and no other.
for (const resubmit of [true, false]) {
  test(`a parent asked about a submission the claim's reactivation clears has one session for it (${resubmit ? 'the manager submits again' : 'the manager does not submit again'})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy', state: null});
    await beforeScope(db, ids);
    const work = await priorWork(db, ids, [ids.developer, ids.reviewer]);
    await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, await acceptWorkers(db, ids, work, true));
    assert.equal((await node(db, ids.root)).decision_needed, true, 'the parent is asked about the submission');
    const research = await researchWork(db, ids);
    assert.equal((await tick(db)).action, 'lifecycle');
    const claim = await claimAssignment(db);
    assert.equal(claim.job.id, research.job);
    assert.deepEqual(await cleared(db, ids.manager), ['active', null, null], 'the claim clears the submission');
    assert.equal((await node(db, ids.root)).decision_needed, true, 'the parent keeps the request');
    await completeJob(db, claim, {output: 'Cited rule evidence'});
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'the outcome reaches the manager first');
    const again = (await priorWork(db, ids, [ids.reviewer]))[ids.reviewer];
    await decide(db, resubmit ? [{action: 'certify', nodeId: ids.reviewer, assignmentId: again, checks: passedChecks((await node(db, ids.reviewer)).acceptance, again)},
      {action: 'submit_component', assignmentId: again, checks: passedChecks((await node(db, ids.manager)).acceptance, again)}] : [{action: 'ready'}]);
    assert.equal((await tick(db)).schedule.nodeId, ids.root, "the parent's one session");
    const submission = (await node(db, ids.manager)).completion_submission;
    assert.equal(Boolean(submission), resubmit, resubmit ? 'it decides the new submission' : 'nothing of the cleared submission is left to decide');
    await decide(db, resubmit ? [{action: 'certify', nodeId: ids.manager, assignmentId: submission.assignmentId,
      checks: passedChecks((await node(db, ids.manager)).acceptance, submission.assignmentId)}] : [{action: 'ready'}]);
    assert.equal((await sessions(db, ids)).at(-1).status, 'completed');
    assert.equal((await tick(db)).action, 'lifecycle', 'no other session follows');
    assert.equal((await node(db, ids.root)).decision_needed, false);
    assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.manager, ids.root]);
  });
}

// The state of this test is built directly, not reached through an ordinary order of sessions: the manager's batch that
// certifies its workers, and in the hierarchy submits its component, is committed with project_org_decide while
// lifecycle work of one of those workers waits for the manager's decision. A session of lib/projects/organization.ts
// does not send that batch: while work is listed for the manager, expandWorkerResourceCorrections refuses any batch
// that does more than commission that work. The database decides the stored state as it decides any accepted line:
// the next pass reactivates the line of the work, which clears the submission its parent has yet to decide, since the
// component it describes has changed, and the rerun then commits. In the direct shape the Project Director certifies
// its workers itself.
for (const shape of SHAPES) {
  test(`a line accepted by a batch committed directly while its lifecycle work waits is reactivated before its manager decides (${shape})`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape, state: 'failed'});
    const work = await priorWork(db, ids, [ids.developer, ids.reviewer]);
    assert.equal((await tick(db)).schedule.nodeId, ids.manager);
    await decide(db, await acceptWorkers(db, ids, work, shape === 'hierarchy'));
    assert.deepEqual(await lineStatus(db, ids, ['manager', 'developer', 'reviewer']), {manager: 'active', developer: 'accepted', reviewer: 'accepted'});
    if (shape === 'hierarchy') assert.ok((await node(db, ids.manager)).completion_submission, 'the component waits for its parent');
    assert.equal(await remaining(db, ids.reviewer), 0);

    const second = await tick(db);
    assert.equal(second.schedule.nodeId, ids.manager, 'the work still waits for its manager');
    assert.deepEqual(await lineStatus(db, ids, ['manager', 'developer', 'reviewer']), {manager: 'active', developer: 'accepted', reviewer: 'active'});
    assert.deepEqual(await cleared(db, ids.reviewer), ['active', null, null]);
    assert.equal((await node(db, ids.manager)).completion_submission, null, 'its parent accepts it again only after a new submission');
    assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data.nodes), [[
      {nodeId: ids.reviewer, kind: 'worker', priorStatus: 'accepted', submissionCleared: false},
      ...shape === 'hierarchy' ? [{nodeId: ids.manager, kind: 'manager', priorStatus: 'active', submissionCleared: true}] : []]]);
    const stage = await managementStage(db, ids.project);
    assert.deepEqual(stage.resource.map(s => [s.assignmentId, s.rerun]), [[ids.lifecycle.review, true]]);
    await decide(db, stage.correct(await unchanged(db, ids.lifecycle.contract)));
    assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
    assert.equal((await tick(db)).action, 'lifecycle');
    assert.equal((await claimAssignment(db)).job.id, ids.lifecycle.review);
    assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.manager]);
  });
}

test('uncontracted work of an accepted component whose window ran out is listed for a new contract once its line is reactivated', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'expired_window', false);
  assert.deepEqual(await attentionOf(db, ids.lifecycle.mission), [{manager_id: ids.manager, assignment_id: ids.lifecycle.review, reason: 'expired_window'}]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  assert.deepEqual(await lineStatus(db, ids, ['manager', 'developer', 'reviewer']), {manager: 'active', developer: 'accepted', reviewer: 'active'});
  const stage = await managementStage(db, ids.project);
  assert.deepEqual([stage.resource, stage.pending], [[], [{assignmentId: ids.lifecycle.review, workerId: ids.reviewer, role: 'review'}]],
    'the pending commissioning stage lists the work of the reactivated worker');
  await decide(db, [{action: 'authorize_assignment', assignmentId: ids.lifecycle.review, smart: reviewSmart(ids)}]);
  assert.ok(await one(db, 'select id from public.project_worker_contracts where target_assignment=$1', [ids.lifecycle.review]), 'the contract is recorded');
  assert.deepEqual(await missionState(db, ids.lifecycle.mission), {status: 'running', detail: null});
  assert.equal((await tick(db)).action, 'lifecycle');
  assert.equal((await claimAssignment(db)).job.id, ids.lifecycle.review);
});

test('a reopen returns its package to the manager of an accepted component, which decides the repair within an active line', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await stored(db, 'select public.fixture_failed_final_assessment($1)', [ids]);
  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager);
  assert.equal((await pkg(db, ids.package)).status, 'rejected');
  assert.deepEqual(await cleared(db, ids.manager), ['active', null, null], 'its parent accepts it again only after a new submission');
  const [reopened] = await events(db, ids.project, 'package_reopened_by_independent_failure');
  assert.deepEqual(reopened.data.reactivated, [{nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}]);
  assert.ok(await remaining(db, ids.manager) > 0, "the manager's own session runs within an active line");
  await decide(db, [{action: 'repair_package', packageId: ids.package}]);
  assert.equal((await pkg(db, ids.package)).status, 'repair');
});

test("a reopen clears the component submission of an active package manager that its parent has yet to decide", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const work = await priorWork(db, ids, [ids.developer, ids.reviewer]);
  await stored(db, 'update public.project_organization_nodes set decision_needed=true where id=$1', [ids.manager]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await decide(db, await acceptWorkers(db, ids, work, true));
  assert.ok((await node(db, ids.manager)).completion_submission, 'the component waits for its parent');
  await stored(db, 'select public.fixture_failed_final_assessment($1)', [ids]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  assert.deepEqual(await cleared(db, ids.manager), ['active', null, null], 'its parent accepts it again only after a new submission');
  const [reopened] = await events(db, ids.project, 'package_reopened_by_independent_failure');
  assert.deepEqual(reopened.data.reactivated, [{nodeId: ids.manager, kind: 'manager', priorStatus: 'active', submissionCleared: true}]);
  await decide(db, [{action: 'repair_package', packageId: ids.package}]);
  assert.equal((await pkg(db, ids.package)).status, 'repair');
});

test('a reopen below an accepted Functional Director reactivates the line above the package manager, which then decides the repair', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  ids.director = await functionalDirector(db, ids);
  await acceptOrganization(db, ids);
  await stored(db, 'select public.fixture_failed_final_assessment($1)', [ids]);
  assert.equal(await remaining(db, ids.manager), 0);
  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager);
  assert.deepEqual(await lineStatus(db, ids, ['root', 'director', 'manager', 'developer', 'reviewer']),
    {root: 'active', director: 'active', manager: 'active', developer: 'accepted', reviewer: 'accepted'},
    "the package's workers are reactivated when the repair's own assignments are bound to them");
  const [reopened] = await events(db, ids.project, 'package_reopened_by_independent_failure');
  assert.deepEqual(reopened.data.reactivated, [{nodeId: ids.manager, kind: 'manager', priorStatus: 'accepted', submissionCleared: true},
    {nodeId: ids.director, kind: 'manager', priorStatus: 'accepted', submissionCleared: true}]);
  assert.ok(await remaining(db, ids.manager) > 0, "the manager's own session runs within an active line");
  await decide(db, [{action: 'repair_package', packageId: ids.package}]);
  assert.equal((await pkg(db, ids.package)).status, 'repair');
});

test('lifecycle work of an accepted component whose manager is past its own deadline is offered to nobody and stops by name', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  const submission = (await node(db, ids.manager)).completion_submission;
  await addLifecycle(db, ids, 'failed');
  await stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.manager]);
  const asked = (await sessions(db, ids)).length;
  const first = await tick(db);
  assert.equal(first.action, 'block');
  assert.match(first.detail, WINDOW_STOP);
  assert.equal((await sessions(db, ids)).length, asked, 'nobody is asked');
  assert.deepEqual(await lineStatus(db, ids, ['manager', 'reviewer']), {manager: 'accepted', reviewer: 'accepted'}, 'no line is reactivated for work offered to nobody');
  assert.deepEqual((await node(db, ids.manager)).completion_submission, submission);
  assert.equal((await events(db, ids.project, LINE)).length, 0);
  const [block] = await events(db, ids.project, 'block');
  assert.equal(block.data.namedStop, 'window_unavailable');
  assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'window_unavailable', reason: NAMED_WAIT});
});

// A manager whose line of the work has no accepted node is only flagged: no node of the line is written, so nothing its
// parent has yet to decide is cleared, and no reactivation is recorded.
test('a manager whose reporting line has no accepted node is only flagged, and no node of the line changes', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'failed'});
  const rows = async () => (await db.query(`select to_jsonb(n)-'decision_needed' n from public.project_organization_nodes n
    where n.project_id=$1 order by n.id`, [ids.project])).rows;
  const before = await rows();
  const first = await tick(db);
  assert.equal(first.action, 'wait');
  assert.equal(first.schedule.nodeId, ids.manager, 'the manager of the contract decides the rerun');
  assert.deepEqual(await rows(), before);
  assert.deepEqual(await events(db, ids.project, LINE), []);
});

// A manager that certified its workers and submitted its component, then rejected the worker of the waiting work in
// the same decision, has an all-active line again: it is only flagged, so the submission its parent has yet to decide
// stays as the release keeps it, and no reactivation is recorded.
test('a manager whose reporting line is active again keeps the component submission its parent has yet to decide', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'failed'});
  const work = await priorWork(db, ids, [ids.developer, ids.reviewer]);
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await decide(db, [...await acceptWorkers(db, ids, work, true),
    {action: 'reject', nodeId: ids.reviewer, findings: 'The review is repeated with the failed lifecycle job.'}]);
  assert.deepEqual(await lineStatus(db, ids, ['root', 'manager', 'developer', 'reviewer']),
    {root: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
  assert.ok((await node(db, ids.manager)).completion_submission, 'the component waits for its parent');
  const rows = async () => (await db.query(`select to_jsonb(n)-'decision_needed' n from public.project_organization_nodes n
    where n.project_id=$1 order by n.id`, [ids.project])).rows;
  const before = await rows();
  const second = await tick(db);
  assert.equal(second.schedule.nodeId, ids.manager, 'the work still waits for its manager');
  assert.deepEqual(await rows(), before, 'no node of the line is written');
  assert.deepEqual(await events(db, ids.project, LINE), []);
});

test('without the change a contracted job refused at model-request admission also reaches the manager of its contract', async () => {
  const db = await release.fresh('released');
  const ids = await seed(db, {shape: 'hierarchy', state: 'pending'});
  const correction = await refusedAtAdmission(db, ids);
  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager, 'the release corrects it through its manager');
  await decide(db, [await measuredCorrection(db, correction)]);
  assert.equal((await jobState(db, ids.lifecycle.review)).status, 'queued');
});

for (const state of ['expired_window', 'failed']) test(`a manager whose sessions about lifecycle work failed twice is not asked again; the Project Director decides the release's escalation (${state})`, async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state});
  for (const round of [1, 2]) {
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal((await tick(db)).action, 'wait', 'the failed session ' + round + ' is recorded');
  }
  const escalated = (await db.query("select owner_id,origin_id,detail from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  assert.deepEqual(escalated, [{owner_id: ids.root, origin_id: ids.manager, detail: 'Management session failed twice; saved decisions and charges retained.'}]);
  assert.deepEqual((await attentionOf(db, ids.lifecycle.mission)).map(a => a.manager_id), [ids.manager], 'the work is still the manager\'s to decide');
  assert.equal(await scalar(db, 'select public.project_org_manager_attention($1) a', [ids.lifecycle.mission]), false, 'but it does not ask the manager again');
  const third = await tick(db);
  assert.equal(third.schedule.nodeId, ids.root, 'the parent the release escalated to decides');
  assert.equal((await node(db, ids.manager)).decision_needed, false);
  const [exception] = (await db.query("select id from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  await decide(db, [{action: 'escalate', exceptionId: exception.id}]);
  assert.equal(await scalar(db, 'select status from public.project_organization_exceptions where id=$1', [exception.id]), 'owner_required');
  // The Project Director decides the assessment itself; the manager is still not asked.
  const fourth = await tick(db);
  assert.equal(fourth.schedule.nodeId, ids.root);
  await decide(db, [{action: 'ready'}]);
  const fifth = await tick(db);
  assert.equal(fifth.action, 'block', 'a decision that changed nothing is not repeated');
  assert.equal(fifth.detail, UNCHANGED + 'the recovery interval.');
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.manager, ids.root, ids.root]);
});

// The line of the work is reactivated once, on the pass that first asks its manager; when that manager's sessions then
// fail twice, the release's escalation goes to its parent and the line is not written again.
test("a manager whose line was reactivated and whose sessions then failed twice is not asked again; its parent decides the release's escalation", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'failed');
  for (const round of [1, 2]) {
    assert.equal((await tick(db)).schedule.nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal((await tick(db)).action, 'wait');
  }
  const third = await tick(db);
  assert.equal(third.schedule.nodeId, ids.root, 'the parent the release escalated to decides');
  assert.deepEqual(await lineStatus(db, ids, ['root', 'manager', 'developer', 'reviewer']),
    {root: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => e.data.nodes.map(x => x.nodeId)), [[ids.reviewer, ids.manager]],
    'reactivated once, before the sessions');
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.root, ids.manager, ids.manager, ids.root]);
});

// lib/projects/worker.ts itself: after a research job failed, its manager's sessions fail twice, the parent the release
// escalated to sends the exception on to the owner, and nobody is left to ask, so the worker's lifecycle branch stops
// the failed job by name. The stop resumes only when the recorded state changes.
test("a failed research job whose manager's sessions failed twice stops by name in the project worker once its parent escalates to the owner", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const work = await researchWork(db, ids);
  const failure = 'The research result failed its own schema check after its retries.';
  assert.equal((await claimAssignment(db)).job.id, work.job);
  await failJob(db, work.job, work.mission, failure, {detail: failure, diagnostic: {stage: 'work', errorType: 'Error', acceptedIssue: false}});
  assert.deepEqual(await attentionOf(db, work.mission), [{manager_id: ids.manager, assignment_id: work.job, reason: 'lifecycle_rerun'}]);
  const worker = await projectWorker(db);
  const scheduled = pass => pass.calls.find(c => c.name === 'project_org_schedule').result;
  for (const round of [1, 2]) {
    const asked = await worker.pass();
    assert.deepEqual(asked.result, {claimed: 1, status: 'processed'});
    assert.equal(scheduled(asked).nodeId, ids.manager, 'session ' + round + ' belongs to the manager');
    await failSession(db);
    assert.equal(scheduled(await worker.pass()).waiting, true, 'the failed session ' + round + ' is recorded');
  }
  const [exception] = (await db.query("select id,owner_id from public.project_organization_exceptions where project_id=$1 and reason='objective'", [ids.project])).rows;
  assert.equal(exception.owner_id, ids.root, "the release escalates to the manager's parent");
  assert.equal(await scalar(db, 'select public.project_org_manager_attention($1) a', [work.mission]), false, 'the manager is not asked again');
  assert.equal(scheduled(await worker.pass()).nodeId, ids.root, 'the parent decides first');
  await decide(db, [{action: 'escalate', exceptionId: exception.id}]);
  assert.equal(await scalar(db, 'select status from public.project_organization_exceptions where id=$1', [exception.id]), 'owner_required');

  // Nobody is left to ask: the scheduler leaves the stopped mission to the worker, whose lifecycle branch stops it.
  const stop = await worker.pass();
  assert.deepEqual(stop.result, {claimed: 1, status: 'processed'});
  assert.deepEqual(stop.calls.map(c => c.name), ['claim_work_project', 'project_provider_mode', 'project_org_schedule', 'project_org_manager_attention',
    'finish_work_project']);
  assert.equal(scheduled(stop), null);
  assert.deepEqual(stop.calls[3].args, {p_mission: work.mission});
  assert.equal(stop.calls[3].result, false);
  const detail = 'The research worker failed before its result could be verified: ' + failure + JOB_STOP_END;
  assert.equal(stop.calls[4].args.p_action, 'block');
  assert.equal(stop.calls[4].args.p_data.detail, detail);
  const p = await project(db, ids.project);
  assert.equal(p.status, 'blocked');
  assert.equal(p.detail, detail);
  assert.equal((await events(db, ids.project, 'block')).at(-1).data.namedStop, 'lifecycle_job_failed');
  assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT});
  await elapse(db, ids.project, 70);
  assert.deepEqual(await resume(db, ids.project), {waiting: true, kind: 'lifecycle_job_failed', reason: NAMED_WAIT}, 'no recovery interval repeats it');
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager, ids.manager, ids.root]);
});

test('in the direct shape a manager whose sessions failed twice stops the project within its bounded retry authority', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'direct', state: 'expired_window'});
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await failSession(db);
  assert.equal((await tick(db)).action, 'wait');
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  await failSession(db);
  const stopped = await tick(db);
  assert.equal(stopped.action, 'block');
  assert.equal(stopped.detail, 'Project management cannot achieve its objective within bounded retry authority');
  assert.equal((await sessions(db, ids)).length, 2);
});

// A second manager of the hierarchy whose worker's own window cannot hold its share of the same stopped mission, unless
// its worker is given a longer one: its nodes, then its worker's share of the lifecycle mission.
async function secondManager(db, ids, workerMinutes = 5) {
  const [manager, worker, managerAgent, workerAgent] = (await db.query('select gen_random_uuid() id from generate_series(1,4)')).rows.map(r => r.id);
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    for (const [agent, name] of [[managerAgent, 'Second Manager'], [workerAgent, 'Second Reviewer']]) {
      const actor = await scalar(db, 'select gen_random_uuid() id');
      await db.query("insert into public.actors(id,name,system_prompt) values($1,$2,'Fixture agent.')", [actor, 'Fixture ' + name]);
      await db.query(`insert into public.managed_agents(id,actor_id,config) values($1,$2,jsonb_build_object('name',$3::text,'instructions','Fixture agent.',
        'research',false,'attachments',false,'development',false,'maxActiveTasks',2,'maxInputChars',16000,'reviewMode','adaptive'))`, [agent, actor, name]);
    }
    await db.query(`insert into public.project_organization_nodes(id,project_id,parent_id,agent_id,kind,area,name,objective,acceptance,tools,token_limit,deadline,
      depth,decision_needed,status,management_level)
      values($1,$3,$4,$5,'manager','independent_qa','Second Manager',$7,jsonb_build_array('The second review is accepted'),
       array['manage','analysis','repository_review'],3000000,now()+interval '10 hours',1,false,'active','functional_director'),
      ($2,$3,$1,$6,'worker','independent_qa','Second Reviewer','Review the delivered game again',jsonb_build_array('The second review is independent'),
       array['analysis','research','repository_review'],1000000,now()+$8*interval '1 minute',2,false,'active','worker')`,
    [manager, worker, ids.project, ids.root, managerAgent, workerAgent, ids.managerObjective, workerMinutes]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return {manager, worker};
}
async function secondManagerJob(db, ids, {manager, worker}) {
  const job = await scalar(db, 'select gen_random_uuid() id');
  await db.query('begin');
  try {
    await db.query('set local session_replication_role=replica');
    await db.query(`insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts,created_at)
      select $2,j.mission_id,'review_second',j.role,w.agent_id,j.instruction,j.dependencies,j.status,j.attempts,j.created_at
      from public.mission_assignments j,public.project_organization_nodes w where j.id=$1 and w.id=$3`,
    [ids.lifecycle.review, job, worker]);
    await db.query(`insert into public.project_organization_assignments(assignment_id,node_id,contract_hash)
      select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex') from public.project_organization_nodes n where n.id=$2`, [job, worker]);
    await db.query(`insert into public.project_worker_contracts(project_id,manager_id,worker_id,decision_assignment,target_assignment,role,contract,scope_hash,
      parent_hash,agent_version,token_limit,deadline,max_assignments)
      select project_id,$2,$3,decision_assignment,$4,role,contract,scope_hash,parent_hash,agent_version,token_limit,deadline,max_assignments
      from public.project_worker_contracts where id=$1`, [ids.lifecycle.contract, manager, worker, job]);
    await db.query('commit');
  } catch (error) { await db.query('rollback'); throw error; }
  return {manager, worker, job};
}
const secondManagerWork = async (db, ids) => secondManagerJob(db, ids, await secondManager(db, ids));

test("work that no deadline can hold does not ask its manager while another manager's work of the same mission can be decided", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'expired_window'});
  const second = await secondManagerWork(db, ids);
  const detail = (await db.query(`select manager_id,window_limit is null holdable from public.project_org_attention_detail($1)
    order by window_limit is null desc`, [ids.lifecycle.mission])).rows;
  assert.deepEqual(detail, [{manager_id: ids.manager, holdable: true}, {manager_id: second.manager, holdable: false}]);
  assert.equal(await scalar(db, 'select public.project_org_lifecycle_stop($1,$2) s', [ids.project, ids.lifecycle.mission]), null,
    'work of the mission can still be decided');
  const first = await tick(db);
  assert.equal(first.schedule.nodeId, ids.manager, 'the manager whose work a deadline can hold is asked');
  assert.equal((await node(db, second.manager)).decision_needed, false, 'the manager whose work no deadline can hold is not');
  assert.deepEqual((await sessions(db, ids)).map(s => s.project_evidence.organizationNodeId), [ids.manager]);
});

test("the line of an accepted manager whose work no deadline can hold stays accepted while another manager's line is reactivated for its work", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const second = await secondManager(db, ids);
  const accepted = await acceptOrganization(db, ids);
  assert.deepEqual(accepted.sessions.map(s => s.node).sort(), [ids.manager, ids.root, second.manager].sort());
  assert.equal(accepted.sessions.at(-1).node, ids.root);
  await addLifecycle(db, ids, 'expired_window');
  Object.assign(second, await secondManagerJob(db, ids, second));
  const before = await one(db, 'select n.*,w.status worker_status from public.project_organization_nodes n,public.project_organization_nodes w where n.id=$1 and w.id=$2',
    [second.manager, second.worker]);
  assert.deepEqual([before.status, before.worker_status, Boolean(before.completion_submission)], ['accepted', 'accepted', true]);
  assert.deepEqual((await db.query('select manager_id,window_limit is null holdable from public.project_org_attention_detail($1) order by window_limit is null desc',
    [ids.lifecycle.mission])).rows, [{manager_id: ids.manager, holdable: true}, {manager_id: second.manager, holdable: false}]);

  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  const n = await node(db, second.manager);
  assert.deepEqual([n.status, n.decision_needed, n.evidence, n.completion_submission],
    ['accepted', false, before.evidence, before.completion_submission], 'the manager whose work no deadline can hold keeps its acceptance');
  assert.equal((await node(db, second.worker)).status, 'accepted');
  assert.deepEqual((await events(db, ids.project, LINE)).map(e => [e.data.managerId, e.data.nodes.map(x => x.nodeId)]),
    [[ids.manager, [ids.reviewer, ids.manager]]]);
  assert.deepEqual(await lineStatus(db, ids, ['root', 'manager', 'developer', 'reviewer']),
    {root: 'active', manager: 'active', developer: 'accepted', reviewer: 'active'});
});

test('the lines of two managers whose accepted work waits for them are each reactivated and recorded on their own', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const second = await secondManager(db, ids, 600);
  await acceptOrganization(db, ids);
  await addLifecycle(db, ids, 'expired_window');
  Object.assign(second, await secondManagerJob(db, ids, second));
  assert.deepEqual((await attentionOf(db, ids.lifecycle.mission)).map(a => a.manager_id).sort(), [ids.manager, second.manager].sort());
  const first = await tick(db);
  assert.ok([ids.manager, second.manager].includes(first.schedule.nodeId));
  const recorded = (await events(db, ids.project, LINE)).map(e => [e.data.managerId, e.data.work.map(w => w.workerId), e.data.nodes.map(x => x.nodeId)])
    .sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(recorded, [[ids.manager, [ids.reviewer], [ids.reviewer, ids.manager]], [second.manager, [second.worker], [second.worker, second.manager]]]
    .sort((a, b) => a[0].localeCompare(b[0])));
  for (const id of [ids.manager, ids.reviewer, second.manager, second.worker]) assert.deepEqual(await cleared(db, id), ['active', null, null]);
  assert.deepEqual([(await node(db, ids.manager)).decision_needed, (await node(db, second.manager)).decision_needed, (await node(db, ids.root)).decision_needed],
    [true, true, false]);
  assert.equal((await node(db, ids.developer)).status, 'accepted');
});

// Every limit of one bounded repair is checked before any session: the repair that cannot run stops by name.
const LIMITS = [
  ['the package usage limit is reached', async (db, ids) => {
    await stored(db, 'update public.project_work_packages set token_limit=60001 where id=$1', [ids.package]);
    await stored(db, `insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status)
      values(gen_random_uuid(),$1,gen_random_uuid(),'fixture:model',70000,70000,'completed')`, [ids.developmentJob]);
  }],
  ['the package deadline has passed', (db, ids) => stored(db, "update public.project_work_packages set deadline=now()-interval '1 minute' where id=$1", [ids.package])],
  ['the project repair cycle limit is reached', (db, ids) => stored(db, 'update public.work_projects set max_cycles=cycles where id=$1', [ids.project])],
  ["the responsible manager's deadline has passed", (db, ids) => stored(db, "update public.project_organization_nodes set deadline=now()-interval '1 minute' where id=$1", [ids.manager])],
  ['the development contract reached the package attempt limit', async (db, ids) => {
    await stored(db, 'update public.project_work_packages set max_attempts=2 where id=$1', [ids.package]);
    await stored(db, `insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint)
      select gen_random_uuid(),id,'fixture-earlier-assignment' from public.project_worker_contracts where package_id=$1 and role='development'`, [ids.package]);
  }],
];
for (const [limit, setup] of LIMITS) {
  test(`a final assessment failure whose repair exceeds what its package authorises stops by name before any session: ${limit}`, async () => {
    const db = await release.fresh();
    const ids = await seed(db, {shape: 'hierarchy'});
    await setup(db, ids);
    const first = await tick(db);
    assert.equal(first.action, 'block');
    assert.equal(first.detail, UNAVAILABLE + limit + RETAINED);
    assert.equal((await sessions(db, ids)).length, 0);
    assert.equal((await scalar(db, 'select public.project_org_package_repair_availability($1) a', [ids.package])).limit, limit);
  });
}

test('a package that is not awaiting a repair decision has no bounded repair', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy'});
  const a = await scalar(db, 'select public.project_org_package_repair_availability($1) a', [ids.package]);
  assert.equal(a.available, false);
  assert.equal(a.limit, 'the package is not awaiting a repair decision');
});

test("a repair whose capacity deadline is earlier than its contract's own is refused and changes nothing", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy'});
  await tick(db);
  const before = await roleContracts(db, ids);
  const earlier = new Date(Date.now() + 5 * 3600e3).toISOString();
  const capacity = {};
  for (const c of before) capacity[c.role] = {deadline: earlier, expectedContractHash: await contractHash(db, c.contract)};
  await assert.rejects(decide(db, [{action: 'repair_package', packageId: ids.package, capacity}]),
    /Bounded package repair unavailable: the development capacity deadline must match the current contract and lie between/);
  assert.equal((await pkg(db, ids.package)).status, 'rejected');
  assert.deepEqual(await roleContracts(db, ids), before);
});

test('a repair whose role contract has used its assignments up to the package attempt limit is refused at the decision and changes nothing', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy'});
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  // An earlier assignment of the development contract was admitted while the manager was deciding.
  await stored(db, 'update public.project_work_packages set max_attempts=2 where id=$1', [ids.package]);
  await stored(db, `insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint)
    select gen_random_uuid(),id,'fixture-earlier-assignment' from public.project_worker_contracts where package_id=$1 and role='development'`, [ids.package]);
  const before = await roleContracts(db, ids);
  await assert.rejects(decide(db, [{action: 'repair_package', packageId: ids.package}]),
    /Bounded package repair unavailable: the development contract reached the package attempt limit/);
  assert.equal((await pkg(db, ids.package)).status, 'rejected');
  assert.deepEqual(await roleContracts(db, ids), before);
});

test('a package job refused for its SMART authority returns to the manager of the package role contract it runs under', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: null});
  const job = await scalar(db, 'select gen_random_uuid() id');
  await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,payload,status,attempts)
    values($1,$2,'development_retry','development',$3,'Repair the approved package.','{}','queued',0)`, [job, ids.developmentMission, ids.agents.developer]);
  assert.equal(await scalar(db, "select public.mission_claim_refused($1,'SMART assignment capacity exhausted') r", [job]), true);
  const returned = await events(db, ids.project, 'assignment_returned_to_manager');
  assert.equal(returned.length, 1);
  const development = await one(db, "select id from public.project_worker_contracts where package_id=$1 and role='development'", [ids.package]);
  assert.equal(returned[0].data.contractId, development.id);
  assert.equal(returned[0].data.managerId, ids.manager);
  assert.equal(returned[0].data.reason, 'SMART assignment capacity exhausted');
  assert.equal((await node(db, ids.manager)).decision_needed, true);
});

test("an uncontracted job refused for want of its manager's SMART admission returns to the manager of its worker", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'refused', contracted: false});
  assert.equal(await scalar(db, "select public.mission_claim_refused($1,'Immediate manager SMART admission required before worker execution') r", [ids.lifecycle.review]), true);
  const returned = await events(db, ids.project, 'assignment_returned_to_manager');
  assert.equal(returned.length, 1);
  assert.equal(returned[0].data.managerId, ids.manager, "the worker's own manager");
  assert.equal(returned[0].data.contractId, null);
  assert.equal((await node(db, ids.manager)).decision_needed, true);
});

test('an error while returning a refused assignment to its manager never blocks the claim queue', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'refused'});
  await db.query(`create function public.fixture_failed_return() returns trigger language plpgsql as $f$ begin
    if new.event='assignment_returned_to_manager' then raise exception 'Forced failure of the return'; end if; return new; end $f$`);
  await db.query('create trigger fixture_failed_return before insert on public.project_events for each row execute function public.fixture_failed_return()');
  assert.equal((await tick(db)).action, 'lifecycle');
  assert.equal(await claimAssignment(db), null, 'the refused assignment is set aside without an error');
  const job = await one(db, 'select status,available_at>now() later from public.mission_assignments where id=$1', [ids.lifecycle.review]);
  assert.deepEqual(job, {status: 'queued', later: true}, 'and offered again later');
  assert.equal((await events(db, ids.project, 'assignment_admission_refused')).length, 1);
  assert.equal((await events(db, ids.project, 'assignment_returned_to_manager')).length, 0);
});

test("a new contract for another stopped mission's work does not reopen that mission", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'expired_window', contracted: false});
  assert.equal((await tick(db)).schedule.nodeId, ids.manager);
  // Another assessment mission of the project, stopped by its own window, with unexecuted work of the same worker.
  const other = await scalar(db, 'select gen_random_uuid() id'), job = await scalar(db, 'select gen_random_uuid() id');
  const instruction = 'Review the earlier assessment against every approved scenario.';
  await stored(db, `insert into public.agent_missions(id,objective,team,status,token_allowance,deadline,detail,project_id,project_kind,created_at)
    select $1,'Assess the earlier game',team,'blocked',60000,now()-interval '5 minutes',detail,project_id,'assessment',now()-interval '2 hours'
    from public.agent_missions where id=$2`, [other, ids.lifecycle.mission]);
  await stored(db, `insert into public.mission_assignments(id,mission_id,job_key,role,agent_id,instruction,dependencies,status,attempts)
    values($1,$2,'review','review',$3,$4,'{}','queued',0)`, [job, other, ids.agents.reviewer, instruction]);
  await stored(db, `insert into public.project_organization_assignments(assignment_id,node_id,contract_hash)
    select $1,n.id,encode(sha256(convert_to(public.project_canonical(n.acceptance),'UTF8')),'hex') from public.project_organization_nodes n where n.id=$2`, [job, ids.reviewer]);
  assert.equal(await scalar(db, 'select public.project_org_mission_reopenable($1) r', [other]), true);
  const smart = {capability: 'analysis', objective: 'Review the earlier assessment of the game', instruction,
    deliverable: 'A review verdict with one check per approved scenario',
    acceptance: [{criterion: 'Every approved scenario is checked', evidence: 'One check per scenario'}], paths: [],
    inventory: [{item: 'The earlier assessment', contextChars: 2000}], parentObjective: ids.managerObjective,
    estimate: {basis: 'declared_inventory', tokens: 20000, seconds: 900, rationale: 'One bounded review.', uncertainty: 'Low.'},
    tokens: 40000, deadline: new Date(Date.now() + 2 * 3600e3).toISOString(), maxAssignments: 1};
  await decide(db, [{action: 'authorize_assignment', assignmentId: job, smart}]);
  assert.ok(await one(db, 'select id from public.project_worker_contracts where target_assignment=$1', [job]), 'the contract is recorded');
  assert.deepEqual(await missionState(db, other), {status: 'blocked', detail: 'Mission deadline reached. Inspect partial results; no new work will start.'},
    'only the mission the session decides about is reopened by its contracts');
  assert.equal((await events(db, ids.project, 'mission_window_reopened')).length, 0);
});

test("an uncovered project's owner cannot resume a failed job's named stop while its lifecycle mission is stopped", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', covered: false, state: 'failed', contracted: false});
  const first = await tick(db);
  assert.equal(first.action, 'block');
  assert.equal(first.detail, JOB_STOP + ids.lifecycle.failure + JOB_STOP_END);
  await assert.rejects(db.query("select public.control_work_project($1,$2,$3,'resume')", [ids.project, ids.actor, ids.chat]), /This milestone is blocked or expired/);
});

test("identical findings after a targeted repair stay a terminal failure for an uncovered project", async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', covered: false, state: null});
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
  await tick(db);
  const p = await project(db, ids.project);
  assert.equal(p.status, 'failed');
  assert.equal(p.detail, 'The same acceptance failure remains after targeted repair. Execution failed; no identical repair was started.');
  assert.equal((await events(db, ids.project)).some(e => e.data?.namedStop), false, 'a terminal failure records no named stop');
});

test('a repeated error that ends an uncovered project records no named stop, whatever its detail', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', covered: false, state: null});
  const detail = WINDOW + '0. No management session was started; saved work and usage records are retained.';
  for (const round of [1, 2]) {
    const claim = await scalar(db, 'select public.claim_work_project() c');
    assert.equal(claim?.id, ids.project, 'claimed for error ' + round);
    await db.query('select public.finish_work_project($1,$2,$3,$4)', [claim.id, claim.lease, 'error', {detail}]);
  }
  const p = await project(db, ids.project);
  assert.equal(p.status, 'failed');
  assert.equal(p.detail, detail);
  assert.equal((await events(db, ids.project)).some(e => e.data?.namedStop || e.data?.cause?.namedStop), false, 'a terminal failure records no named stop');
});

// What a management decision can change is part of the recorded state, each record whole: a change of any of them
// resumes a named stop, and a session about it is never braked as unchanged.
test('every component of the recorded management state changes the state when it changes', async () => {
  const db = await release.fresh();
  const ids = await seed(db, {shape: 'hierarchy', state: 'failed'});
  const state = () => scalar(db, 'select public.project_org_management_state($1,$2) s', [ids.project, ids.lifecycle.mission]);
  const base = await state();
  assert.equal(await state(), base, 'the same state, the same digest');
  const account = `insert into public.benchmark_budget_accounts(id,arm,owner_actor_id,cap_tokens,developer_task_id,developer_project_id)
    select '7a000000-0000-4000-8000-000000000001','developer',actor_id,1000,:review,id from public.work_projects where id=:project`;
  const changes = [
    ['phase', "update public.work_projects set phase='research' where id=:project"],
    ['milestone', 'update public.work_projects set milestone_index=milestone_index+1 where id=:project'],
    ['head', "update public.work_projects set verified_sha=repeat('cd',20) where id=:project"],
    ['scope', "update public.work_projects set approved_hash=repeat('0',64) where id=:project"],
    ['cycles', 'update public.work_projects set cycles=cycles+1 where id=:project'],
    ['preview', "update public.work_projects set preview=jsonb_set(preview,'{headSha}','\"other\"') where id=:project"],
    ['request', "update public.work_projects set clarifications='Use the larger board.' where id=:project"],
    ['bounds: deadline', "update public.work_projects set deadline=deadline+interval '1 hour' where id=:project"],
    ['bounds: cycle limit', 'update public.work_projects set max_cycles=max_cycles-1 where id=:project'],
    ['bounds: mission limit', 'update public.work_projects set max_missions=max_missions+1 where id=:project'],
    ['bounds: tokens', 'update public.work_projects set token_allowance=token_allowance+1 where id=:project'],
    ['mission', "update public.agent_missions set detail='Inspect the saved review.' where id=:mission"],
    ['jobs', "update public.mission_assignments set detail='Provider outcome reconciled.' where id=:review"],
    ['calls', "insert into public.mission_calls(id,job_id,lease,model,reserved_tokens,actual_tokens,status) values(gen_random_uuid(),:review,gen_random_uuid(),'fixture:model',10,10,'completed')"],
    ['settlement', [account, "insert into public.benchmark_budget_calls(account_id,request_key,model,reserved_tokens,state) values('7a000000-0000-4000-8000-000000000001','fixture-call','fixture:model',10,'reserved')"]],
    ['packages', "update public.project_work_packages set findings='[\"A finding\"]' where project_id=:project"],
    ['package attempts', "insert into public.project_work_package_attempts(package_id,attempt,mission_id,base_sha) select id,2,:mission,repeat('12',20) from public.project_work_packages where project_id=:project"],
    ['contracts', 'update public.project_worker_contracts set token_limit=token_limit+1 where target_assignment=:review'],
    ['contract admissions', "insert into public.project_worker_admissions(assignment_id,contract_id,fingerprint) select gen_random_uuid(),id,'fixture' from public.project_worker_contracts where target_assignment=:review"],
    ['exceptions', "insert into public.project_organization_exceptions(project_id,origin_id,owner_id,reason,detail) select :project,id,parent_id,'routine','A recorded exception' from public.project_organization_nodes where project_id=:project and kind='worker' limit 1"],
    ['nodes', "update public.project_organization_nodes set deadline=deadline+interval '1 hour' where project_id=:project and kind='worker'"],
    ['plans', "update public.project_organization_plans set purpose='Deliver the larger board' where node_id in (select id from public.project_organization_nodes where project_id=:project)"],
    ['dependencies', "insert into public.project_organization_dependencies(project_id,node_id,depends_on) select :project,a.id,b.id from public.project_organization_nodes a,public.project_organization_nodes b where a.project_id=:project and b.project_id=:project and a.kind='worker' and b.kind='worker' and a.id<>b.id limit 1"],
    ['work', "insert into public.project_organization_work(project_id,node_id,decision_id,capability,instruction,status) select :project,n.id,d.id,'analysis','Analyse the game.','queued' from public.project_organization_nodes n,public.project_organization_decisions d where n.project_id=:project and n.kind='worker' and d.project_id=:project limit 1"],
    ['scope grants', "insert into public.project_organization_scope_grants(node_id,scope_hash,paths) select id,repeat('0',64),array['app/demo/'] from public.project_organization_nodes where project_id=:project and kind='worker' limit 1"],
    ['closures', "insert into public.project_organization_closures(project_id,director_id,decision_id,scope_hash,head_sha,receipt) select :project,id,gen_random_uuid(),repeat('0',64),repeat('ab',20),'{}' from public.project_organization_nodes where project_id=:project and kind='project_director'"],
  ];
  for (const [component, change] of changes) {
    await db.query('begin');
    try {
      await db.query('set local session_replication_role=replica');
      for (const statement of [change].flat()) {
        const names = [], text = statement.replace(/:(project|mission|review)\b/g, (_, name) => {
          if (!names.includes(name)) names.push(name);
          return '$' + (names.indexOf(name) + 1) + '::uuid';
        });
        await db.query(text, names.map(name => ({project: ids.project, mission: ids.lifecycle.mission, review: ids.lifecycle.review})[name]))
          .catch(error => { throw new Error(component + ': ' + error.message); });
      }
      assert.notEqual(await state(), base, component);
    } finally { await db.query('rollback'); }
  }
  assert.equal(await state(), base);
  // Per-session bookkeeping is not part of it.
  await stored(db, 'update public.project_organization_nodes set decision_needed=not decision_needed where project_id=$1', [ids.project]);
  await stored(db, "update public.mission_assignments set available_at=now()+interval '5 minutes' where id=$1", [ids.lifecycle.review]);
  assert.equal(await state(), base, 'decision flags and offer times are bookkeeping');
});
