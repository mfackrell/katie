import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

// The server side of an owner's standing authorization: when it applies, which checks precede the decision,
// and that every doubt is a refusal. The decision itself is the database's and is pinned by its own suite.
const {awaitsDecision, standingAuthorization, decideOnStandingAuthorization, commitOnStandingAuthorization, resumeStandingProjects, STANDING_STALE, STANDING_APPLIED_EVENT} = modules()('@/lib/projects/standing-authorization');
const owner = '30000000-0000-4000-8000-000000000001', project = '30000000-0000-4000-8000-000000000002', task = '30000000-0000-4000-8000-000000000003';
const standing = '30000000-0000-4000-8000-000000000004', id = 'd'.repeat(64), release = 'e'.repeat(40), hash = 'f'.repeat(64);
const checkpoint = {checkpointSha: 'a'.repeat(40), runId: '7'};
const live = (over = {}) => ({state: 'pending', stale: false, projectId: project, taskId: task,
  proposal: {id, owner_id: owner, task_id: task, project_id: project, snapshot_hash: hash, checkpoint, proposal: {authorization: 'delivery-authorization-v1'}}, ...over});
const dbOf = ({covered = standing, decided = {state: 'approved', standing: true}, fail = {}} = {}) => {
  const calls = [];
  return {calls, rpc: async (name, args) => {
    calls.push([name, args]);
    if (fail[name]) return {data: null, error: {message: fail[name]}};
    return {data: name === 'developer_standing_authorization' ? covered : decided, error: null};
  }};
};
const checksOf = (over = {}) => {
  const seen = [];
  return {seen,
    evidence: async taskId => { seen.push(['evidence', taskId]); return {ownerId: owner, snapshotHash: hash, checkpointDigest: JSON.stringify(checkpoint), ...(over.evidence ?? {})}; },
    digest: value => JSON.stringify(value),
    release: async () => { seen.push(['release']); return 'release' in over ? over.release : release; }};
};
const impeded = reason => error => error?.name === 'LifecycleImpediment' && error.reason === reason;

test('only a current, undecided proposal can be decided', () => {
  assert.equal(awaitsDecision(live()), true);
  assert.equal(awaitsDecision(live({stale: true})), false);
  assert.equal(awaitsDecision(live({state: 'authorized'})), false);
  assert.equal(awaitsDecision(live({state: 'none', proposal: null})), false);
  assert.equal(awaitsDecision(live({proposal: null})), false);
});

test('a covered project has its live plan committed after the same checks as an owner approval', async () => {
  const db = dbOf(), checks = checksOf();
  assert.equal(await decideOnStandingAuthorization(db, checks, owner, live()), 'approved');
  assert.deepEqual(db.calls, [
    ['developer_standing_authorization', {p_owner: owner, p_project: project}],
    ['developer_standing_decide', {p_task: task, p_proposal: id, p_release: release}],
  ]);
  assert.deepEqual(checks.seen, [['evidence', task], ['release']], 'the authenticated state and the qualified release are read before the decision');
  assert.equal(STANDING_APPLIED_EVENT, 'lifecycle_standing_authorization_applied');
});

test('without a standing authorization nothing is checked and nothing is decided', async () => {
  for (const covered of [null, '', 'not-an-id', 0, {}]) {
    const db = dbOf({covered}), checks = checksOf();
    assert.equal(await decideOnStandingAuthorization(db, checks, owner, live()), 'none');
    assert.deepEqual(db.calls.map(call => call[0]), ['developer_standing_authorization']);
    assert.deepEqual(checks.seen, []);
    assert.equal(await standingAuthorization(dbOf({covered}), owner, project), null);
  }
  assert.equal(await standingAuthorization(dbOf(), owner, project), standing);
});

test('nothing to decide, or a proposal of another owner or task, is left alone', async () => {
  for (const state of [live({stale: true}), live({state: 'authorized'}), live({proposal: null}),
    live({proposal: {...live().proposal, owner_id: '30000000-0000-4000-8000-0000000000ff'}}), live({proposal: {...live().proposal, task_id: '30000000-0000-4000-8000-0000000000fe'}})]) {
    const db = dbOf(), checks = checksOf();
    assert.equal(await decideOnStandingAuthorization(db, checks, owner, state), 'none');
    assert.deepEqual(db.calls, []); assert.deepEqual(checks.seen, []);
  }
});

test('a proposal that no longer matches the authenticated state is not decided', async () => {
  for (const evidence of [{ownerId: '30000000-0000-4000-8000-0000000000ff'}, {snapshotHash: '0'.repeat(64)}, {checkpointDigest: 'changed'}]) {
    const db = dbOf(), checks = checksOf({evidence});
    await assert.rejects(decideOnStandingAuthorization(db, checks, owner, live()), impeded(STANDING_STALE));
    assert.deepEqual(db.calls.map(call => call[0]), ['developer_standing_authorization'], 'the decision is never asked for');
    assert.deepEqual(checks.seen, [['evidence', task]]);
  }
});

test('a release that is not the qualified one decides nothing', async () => {
  for (const unqualified of [null, '']) {
    const db = dbOf();
    await assert.rejects(decideOnStandingAuthorization(db, checksOf({release: unqualified}), owner, live()), impeded('standing_release_unqualified'));
    assert.deepEqual(db.calls.map(call => call[0]), ['developer_standing_authorization']);
  }
});

test('a refusal of the database is an impediment, never an approval', async () => {
  await assert.rejects(decideOnStandingAuthorization(dbOf({fail: {developer_standing_authorization: 'offline'}}), checksOf(), owner, live()), impeded('standing_authorization_unavailable'));
  const refused = dbOf({fail: {developer_standing_decide: JSON.stringify({message: 'DELIVERY_CAPACITY_NOT_GUARANTEED: {"guaranteed":false}'})}});
  await assert.rejects(decideOnStandingAuthorization(refused, checksOf(), owner, live()),
    error => impeded('standing_decision_refused')(error) && error.detail.message.startsWith('DELIVERY_CAPACITY_NOT_GUARANTEED') && error.detail.proposalId === id);
  // What the database calls stale, expired or superseded is rebuilt, exactly like a mismatch found before asking.
  for (const code of ['DELIVERY_PROPOSAL_STALE', 'DELIVERY_PROPOSAL_EXPIRED', 'DELIVERY_PROPOSAL_SUPERSEDED'])
    await assert.rejects(decideOnStandingAuthorization(dbOf({fail: {developer_standing_decide: JSON.stringify({message: code})}}), checksOf(), owner, live()),
      error => impeded(STANDING_STALE)(error) && error.detail.message === code);
  await assert.rejects(decideOnStandingAuthorization(dbOf({fail: {developer_standing_decide: 'STANDING_AUTHORIZATION_REQUIRED'}}), checksOf(), owner, live()), impeded('standing_decision_refused'));
  for (const decided of [null, {}, {state: 'pending'}, {state: 'authorized'}, 'approved'])
    await assert.rejects(decideOnStandingAuthorization(dbOf({decided}), checksOf(), owner, live()), impeded('standing_decision_refused'));
  assert.equal(await decideOnStandingAuthorization(dbOf({decided: {state: 'rejected', standing: false}}), checksOf(), owner, live()), 'rejected', 'terms the owner refused stay refused');
  await assert.rejects(decideOnStandingAuthorization(dbOf(), {...checksOf(), evidence: async () => { throw new Error('GitHub unavailable'); }}, owner, live()), /GitHub unavailable/);
});

test('a proposal that no longer matches is rebuilt once, and a rebuild that changes nothing is stated', async () => {
  const rebuilding = (next, over = {}) => { const checks = checksOf(over); return {...checks, rebuilt: [], rebuild: async function (taskId) { this.rebuilt.push(taskId); return next; }}; };
  // Committed at once: nothing is rebuilt.
  const direct = rebuilding('unused');
  assert.equal(await commitOnStandingAuthorization(dbOf(), direct, owner, live()), 'approved');
  assert.deepEqual(direct.rebuilt, []);
  assert.equal(await commitOnStandingAuthorization(dbOf({covered: null}), rebuilding('unused'), owner, live()), 'none');
  // A mismatch found before asking, and one the database reports, both rebuild; the next pass decides the new proposal.
  const before = rebuilding('1'.repeat(64), {evidence: {snapshotHash: '0'.repeat(64)}});
  assert.equal(await commitOnStandingAuthorization(dbOf(), before, owner, live()), 'rebuilt');
  assert.deepEqual(before.rebuilt, [task]);
  const database = dbOf({fail: {developer_standing_decide: JSON.stringify({message: 'DELIVERY_PROPOSAL_STALE'})}});
  assert.equal(await commitOnStandingAuthorization(database, rebuilding('1'.repeat(64)), owner, live()), 'rebuilt');
  // No proposal could be prepared: that failure was recorded where it happened.
  assert.equal(await commitOnStandingAuthorization(database, rebuilding(null), owner, live()), 'rebuilt');
  // The same proposal again cannot converge by itself: a typed impediment that backs off, never a silent loop.
  await assert.rejects(commitOnStandingAuthorization(database, rebuilding(id), owner, live()),
    error => impeded('standing_rebuild_unchanged')(error) && error.detail.proposalId === id && error.detail.message === 'DELIVERY_PROPOSAL_STALE');
  // Every other refusal passes through untouched and rebuilds nothing.
  const other = rebuilding('unused', {release: null});
  await assert.rejects(commitOnStandingAuthorization(dbOf(), other, owner, live()), impeded('standing_release_unqualified'));
  assert.deepEqual(other.rebuilt, []);
  const failing = {...checksOf({evidence: {snapshotHash: '0'.repeat(64)}}), rebuild: async () => { throw new Error('offer transaction unavailable'); }};
  await assert.rejects(commitOnStandingAuthorization(dbOf(), failing, owner, live()), /offer transaction unavailable/);
});

test('the upkeep decides on a standing authorization before it would announce, and announces only without one', () => {
  const source = readFileSync(new URL('../lib/agents/development.ts', import.meta.url), 'utf8');
  const upkeep = source.slice(source.indexOf('export async function maintainDeliveryAuthorizations()'));
  const from = upkeep.indexOf("if(action==='wait'){"), wait = upkeep.slice(from, upkeep.indexOf('// The same impediment on an unchanged state waits for its retry delay', from));
  const order = ['if(!awaitsDecision(live))continue;', 'const covered=await coverage(authority);', 'if(covered===null)continue;', 'if(covered){',
    'if(await backsOff(authority,task.id,snapshotHash))continue;', 'commitOnStandingAuthorization(db as unknown as StandingDb,standingChecks,authority.owner_id,live)', 'continue;',
    'announceLiveProposal('].map((text, index, all) => wait.indexOf(text, index ? wait.indexOf(all[index - 1]) : 0));
  assert.ok(order.every(at => at >= 0), 'the wait branch holds every step: ' + order.join(','));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in this order');
  // Coverage that cannot be read is neither answer: the task is left alone for the pass, and nothing is recorded against its state.
  assert.match(upkeep, /const coverage=\(authority:\{owner_id:string;project_id:string\}\)=>standingAuthorization\(db as unknown as StandingDb,authority\.owner_id,authority\.project_id\)\s*\.then\(id=>id!==null,error=>\{console\.warn\([^)]*\);return null;\}\);/);
  assert.equal(upkeep.split('standingAuthorization(').length - 1, 1, 'the upkeep reads coverage in one place only');
  // The checks are the ones the owner route makes: authenticated checkpoint, its digest, and the qualified ordinary release.
  const checks = source.slice(source.indexOf('const standingChecks:StandingChecks&StandingRebuild={'), source.indexOf('* Per-minute upkeep of delivery authorizations.'));
  assert.match(checks, /authenticatedLifecycleCheckpoint\(taskId\)/);
  assert.match(checks, /ownerId:evidence\.snapshot\.ownerId,snapshotHash:evidence\.snapshot\.snapshotHash,checkpointDigest:digest\(evidence\.checkpoint\)/);
  assert.match(checks, /release:\(\)=>qualifiedOrdinaryDevelopmentRelease\(\)/);
  assert.match(checks, /rebuild:async taskId=>\{\s*const prepared=await prepareLifecycleOwnerProposal\(taskId\)/, 'a stale proposal is rebuilt by the ordinary proposal builder');
  const route = readFileSync(new URL('../app/api/projects/lifecycle-approval/route.ts', import.meta.url), 'utf8');
  assert.match(route, /evidence\.snapshot\.ownerId!==principal\|\|evidence\.snapshot\.snapshotHash!==saved\.data\.snapshot_hash\|\|digest\(evidence\.checkpoint\)!==digest\(saved\.data\.checkpoint\)/,
    'the owner route still makes the same comparison');
  // A plan the upkeep has just prepared for a covered project is committed in the same pass, from the state read again.
  const propose = upkeep.slice(upkeep.indexOf('// prepareLifecycleOwnerProposal persists its own impediment.'), upkeep.indexOf("const impediment=impedimentOf(error,'upkeep_failed');"));
  assert.match(propose, /const prepared=await prepareLifecycleOwnerProposal\(task\.id\)[\s\S]*if\(prepared&&'offer' in prepared&&await coverage\(authority\)===true\)\{[\s\S]*'benchmark_lifecycle_live'[\s\S]*commitOnStandingAuthorization\(db as unknown as StandingDb,standingChecks,authority\.owner_id,fresh\.data\)/);
  // The owner's dialog has nothing to show or decide for a covered project, and its polling prepares nothing for one.
  const get = route.slice(route.indexOf('export async function GET('), route.indexOf('export async function POST('));
  const coveredAt = get.indexOf("if(covered&&await standingAuthorization(db as unknown as StandingDb,principal,covered))return reply({state:'none',taskId});");
  assert.ok(coveredAt > 0, 'the status route answers "none" for a covered project');
  for (const later of ["'developer_prepare_initial'", 'prepareLifecycleOwnerProposal(', "?'expired':'pending'", 'reply({state,taskId,proposal:offer.proposal'])
    assert.ok(get.indexOf(later) > coveredAt, later + ' comes only after the coverage check');
  const dialog = readFileSync(new URL('../components/lifecycle-owner-approval.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /if\(!result\|\|result\.state==='none'\|\|/, 'and the dialog renders nothing for "none"');
});

test('the standing resume is one database call per pass; the database alone decides, and an unreadable answer is an error', async () => {
  const round = {resumed: true, projectId: project, managerId: standing, round: 2, standingAuthorizationId: standing};
  const calls = [];
  const db = answer => ({rpc: async (name, args) => { calls.push([name, args]); return answer; }});
  assert.deepEqual(await resumeStandingProjects(db({data: {resumed: [round]}, error: null})), [round]);
  assert.deepEqual(await resumeStandingProjects(db({data: {resumed: []}, error: null})), []);
  assert.deepEqual(calls, [['project_standing_resume_due', {p_release: null}], ['project_standing_resume_due', {p_release: null}]], 'no project, owner or delay is chosen here');
  await assert.rejects(resumeStandingProjects(db({data: null, error: {message: '{"message":"permission denied for function project_standing_resume_due"}'}})), /Standing management retry unavailable: permission denied/);
  for (const data of [null, {}, {resumed: 'yes'}])
    await assert.rejects(resumeStandingProjects(db({data, error: null})), /Standing management retry returned no result/);
});

test('a stop that came back unchanged gets another round only from a release that changed the failed step', async () => {
  const from = 'a'.repeat(40), to = 'b'.repeat(40), held = {held: true, repeated: true, kind: 'management_retry_bound', projectId: project, managerId: standing, release: from};
  const run = async (files, build = to, row = held) => {
    const calls = [];
    const db = {rpc: async (name, args) => { calls.push([name, args]); return {data: name === 'project_standing_resume_due' ? {resumed: [], attest: [], repeated: [row]} : {resumed: true, projectId: project, round: 2}, error: null}; }};
    const rounds = await resumeStandingProjects(db, undefined, () => {}, undefined, build, async () => { if (files instanceof Error) throw files; return files; });
    return [rounds.length, calls.slice(1)];
  };
  assert.deepEqual(await run(['lib/projects/store.ts']), [1, [['project_standing_resume', {p_project: project, p_evidence: {changed: {from, to, files: ['lib/projects/store.ts']}}}]]]);
  assert.deepEqual(await run([]), [0, []], 'an unrelated release is no change');
  assert.deepEqual(await run(['x'], from), [0, []], 'nor is the same one');
  assert.deepEqual(await run(['x'], to, {...held, release: null}), [0, []]);
  const calls = [], held2 = {...held, kind: 'management_evidence'}, assignment = '30000000-0000-4000-8000-000000000006';
  const db = {rpc: async (name, args) => { calls.push(args); return {data: name === 'project_standing_resume_due' ? {resumed: [], attest: [{projectId: project, managerId: standing, assignmentId: assignment}]} : args.p_evidence.changed ? {resumed: true} : held2, error: null}; }};
  assert.equal((await resumeStandingProjects(db, async () => ({chars: 5, inputLimit: 9}), () => {}, undefined, to, async () => ['lib/projects/store.ts'])).length, 1);
  assert.deepEqual(calls.at(-1).p_evidence, {assignmentId: assignment, chars: 5, inputLimit: 9, release: to, changed: {from, to, files: ['lib/projects/store.ts']}}, 'measured evidence of the same size needs a correction as well');
  assert.deepEqual(await run(Error('GitHub cannot be read')), [0, []], 'an unread comparison is no change');
});

test('the evidence stop is lifted only on a measurement that fits, passed back to the database for that one project', async () => {
  const manager = '30000000-0000-4000-8000-000000000005', assignment = '30000000-0000-4000-8000-000000000006', other = '30000000-0000-4000-8000-000000000007';
  const asked = {attest: true, kind: 'management_evidence', projectId: project, managerId: manager, missionId: other, assignmentId: assignment, round: 1};
  const started = {resumed: true, projectId: project, kind: 'management_evidence', managerId: manager, round: 1, standingAuthorizationId: standing};
  const run = async ({attest = [asked], measure, resume = {data: started, error: null}} = {}) => {
    const calls = [], measured = [], reports = [];
    const db = {rpc: async (name, args) => { calls.push([name, args]); return name === 'project_standing_resume_due' ? {data: {resumed: [], attest}, error: null} : resume; }};
    const rounds = await resumeStandingProjects(db, measure && (async request => { measured.push(request); return measure(request); }), (message, detail) => reports.push([message, detail]));
    return {rounds, calls, measured, reports};
  };
  const fits = await run({measure: async () => ({chars: 71283, inputLimit: 96000, sha256: 'x', selectedAssignments: 7})});
  assert.deepEqual(fits.measured, [{projectId: project, managerId: manager, assignmentId: assignment}]);
  assert.deepEqual(fits.calls, [['project_standing_resume_due', {p_release: null}],
    ['project_standing_resume', {p_project: project, p_evidence: {assignmentId: assignment, chars: 71283, inputLimit: 96000}}]], 'only the measured size and limit of that assignment are attested');
  assert.deepEqual(fits.rounds, [started]);

  const over = await run({measure: async () => { throw Error('Required management decision evidence exceeds bounded context; do not omit current contracts'); }});
  assert.deepEqual(over.calls, [['project_standing_resume_due', {p_release: null}]], 'evidence that does not fit changes nothing');
  assert.deepEqual(over.rounds, []);
  assert.equal(over.reports.length, 1); assert.match(over.reports[0][1].reason, /exceeds bounded context/);

  for (const answer of [{chars: 96001, inputLimit: 96000}, {chars: 0, inputLimit: 96000}, {chars: 1.5, inputLimit: 96000}, {chars: 10}, null])
    assert.deepEqual((await run({measure: async () => answer})).calls, [['project_standing_resume_due', {p_release: null}]], 'a measurement that is not a fit is never attested: ' + JSON.stringify(answer));
  for (const request of [{...asked, projectId: 'not-an-id'}, {...asked, managerId: null}, {...asked, assignmentId: undefined}, null])
    assert.deepEqual((await run({attest: [request], measure: async () => ({chars: 1, inputLimit: 2})})).measured, [], 'a request without exact identities is not measured');
  assert.deepEqual((await run({})).calls, [['project_standing_resume_due', {p_release: null}]], 'without a measurement function nothing is attested');

  const held = await run({measure: async () => ({chars: 1, inputLimit: 2}), resume: {data: {held: true, kind: 'management_evidence'}, error: null}});
  assert.deepEqual(held.rounds, [], 'the database may still decline; that is not a started round');
  const refused = await run({measure: async () => ({chars: 1, inputLimit: 2}), resume: {data: null, error: {message: 'permission denied'}}});
  assert.deepEqual(refused.rounds, []); assert.match(refused.reports[0][0], /refused/);
  const two = await run({attest: [asked, {...asked, projectId: other}], measure: async request => { if (request.projectId === project) throw Error('no fit'); return {chars: 5, inputLimit: 9}; }});
  assert.deepEqual(two.calls.map(call => call[0]), ['project_standing_resume_due', 'project_standing_resume'], 'one project that does not fit does not hold back another');
  assert.equal(two.calls[1][1].p_project, other);
});

test('a start that did not fit is measured by this server, and only the database lifts the stop', async () => {
  const build = 'c'.repeat(40), manager = '30000000-0000-4000-8000-000000000005', assignment = '30000000-0000-4000-8000-000000000006', other = '30000000-0000-4000-8000-000000000007';
  // The request names no manager and no assignment: a start belongs to the project.
  const asked = {attest: true, kind: 'start_capacity', projectId: project, phase: 'development', milestoneIndex: 0, activeMissionId: null, round: 1};
  const evidence = {attest: true, kind: 'management_evidence', projectId: other, managerId: manager, assignmentId: assignment, round: 1};
  const started = {resumed: true, projectId: project, kind: 'start_capacity', managerId: null, round: 1, standingAuthorizationId: standing};
  const run = async ({attest = [asked], start, measure, answer = () => ({data: started, error: null}), commit = build} = {}) => {
    const calls = [], measured = [], reports = [];
    const db = {rpc: async (name, args) => { calls.push([name, args]); return name === 'project_standing_resume_due' ? {data: {resumed: [], attest}, error: null} : answer(args); }};
    const rounds = await resumeStandingProjects(db, measure, (message, detail) => reports.push([message, detail]), start && (async request => { measured.push(request); return start(request); }), commit);
    return {rounds, sent: calls.slice(1), measured, reports};
  };
  const composed = {server: {version: 1, fits: true, checks: []}, objective: 'The start', evidence: {a: 1}};
  const fits = await run({start: async () => composed});
  assert.deepEqual(fits.measured, [{projectId: project, phase: 'development'}]);
  assert.deepEqual(fits.sent, [['project_standing_resume', {p_project: project, p_evidence: {...composed, phase: 'development', build}}]]);
  assert.deepEqual([fits.rounds, fits.reports], [[started], []]);
  // The database records every measurement that does not fit, so it is sent as well.
  const large = {server: {version: 1, fits: false, checks: []}};
  const held = await run({start: async () => large, answer: () => ({data: {held: true, kind: 'start_capacity', reason: 'the start does not fit its limits', key: 'k'}, error: null})});
  assert.deepEqual(held.sent, [['project_standing_resume', {p_project: project, p_evidence: {...large, phase: 'development', build}}]]);
  assert.deepEqual(held.rounds, []);
  assert.deepEqual(held.reports, [['Standing start retry held', {project, phase: 'development', reason: 'the start does not fit its limits'}]]);
  // With nothing to measure the build stands for the attempt, and the measurement cannot name another phase or build.
  assert.deepEqual((await run({start: async () => ({})})).sent, [['project_standing_resume', {p_project: project, p_evidence: {phase: 'development', build}}]]);
  assert.deepEqual((await run({start: async () => ({phase: 'research', build: 'other'})})).sent[0][1].p_evidence, {phase: 'development', build});

  const failed = await run({start: async () => { throw Error('Start capacity could not be measured: timeout'); }});
  assert.deepEqual([failed.sent, failed.rounds], [[], []], 'a size that is not known is not sent');
  assert.deepEqual(failed.reports, [['Standing start measurement unavailable', {project, phase: 'development', reason: 'Start capacity could not be measured: timeout'}]]);
  for (const commit of [null, '', 'main', build.slice(1), build.toUpperCase(), build + 'c']) {
    const unknown = await run({start: async () => composed, commit});
    assert.deepEqual([unknown.sent, unknown.measured, unknown.reports.map(r => r[0])], [[], [], ['Standing start retry needs the commit of this build']], String(commit));
  }
  const refused = await run({start: async () => composed, answer: () => ({data: null, error: {message: '{"message":"permission denied"}'}})});
  assert.deepEqual([refused.rounds, refused.reports], [[], [['Standing start retry refused', {project, reason: 'permission denied'}]]]);
  for (const answer of [null, {}, {resumed: 'yes'}, {waiting: true}]) assert.deepEqual((await run({start: async () => composed, answer: () => ({data: answer, error: null})})).rounds, [], JSON.stringify(answer));
  for (const request of [{...asked, projectId: 'not-an-id'}, {...asked, projectId: undefined}, null]) assert.deepEqual((await run({attest: [request], start: async () => composed})).sent, []);
  // A server without a measurement of its own sends nothing, and has nothing to report.
  const without = await run({attest: [asked, evidence]});
  assert.deepEqual([without.sent, without.rounds, without.reports], [[], [], []]);
  const long = await run({start: async () => { throw Error('r'.repeat(500)); }});
  assert.deepEqual(long.reports[0][1].reason, 'r'.repeat(200));
  assert.deepEqual((await run({attest: [{...asked, managerId: manager, assignmentId: assignment}], measure: async () => ({chars: 1, inputLimit: 2})})).sent, [], 'a start is no evidence of a manager');
  assert.deepEqual((await run({attest: [{...asked, kind: undefined}], start: async () => composed, measure: async () => ({chars: 1, inputLimit: 2})})).sent, [], 'a request that does not name this stop is not one');

  // Each kind of stop has its own measurement, in any order, and one failure holds back no other project.
  const both = await run({attest: [{...asked, projectId: standing}, evidence, asked], start: async request => { if (request.projectId === standing) throw Error('timeout'); return composed; }, measure: async request => { assert.equal(request.projectId, other); return {chars: 5, inputLimit: 9}; }});
  assert.deepEqual(both.sent.map(([, args]) => [args.p_project, Object.keys(args.p_evidence)]), [[other, ['assignmentId', 'chars', 'inputLimit', 'release']], [project, ['server', 'objective', 'evidence', 'phase', 'build']]]);
  assert.deepEqual((await run({attest: [evidence, asked], start: async () => composed})).sent.map(([, args]) => args.p_project), [project]);
});

test('every scheduler pass offers the standing resume, after the delivery upkeep, and a failure never stops the batch', () => {
  const worker = readFileSync(new URL('../lib/projects/worker.ts', import.meta.url), 'utf8');
  const batch = worker.slice(worker.indexOf('export async function runProjectBatch('));
  const maintenance = batch.slice(batch.indexOf('const maintenance=(async()=>{'), batch.indexOf('})();'));
  const upkeep = maintenance.indexOf('await Promise.resolve().then(maintainDeliveryAuthorizations)');
  const resume = maintenance.indexOf('await Promise.resolve().then(()=>resumeStandingProjects(getSupabaseAdminClient() as unknown as StandingDb,');
  assert.ok(upkeep > 0 && resume > upkeep, 'the resume follows the delivery upkeep inside the maintenance sequence');
  assert.ok(maintenance.slice(resume).replace(/\s+/g, ' ').startsWith('await Promise.resolve().then(()=>resumeStandingProjects(getSupabaseAdminClient() as unknown as StandingDb, ' +
    'request=>preflightManagementContext(request.projectId,request.managerId,undefined,request.assignmentId), '),
    'the measurement is the production evidence assembler for the failed assignment of that manager: no model call, no chosen limit');
  assert.match(maintenance.slice(resume), /\.then\(rounds=>\{[^}]*console\.info\('\[Projects\] Standing retry started'[\s\S]*?\.catch\(error=>\{console\.error\('\[Projects\] Standing management retry failed'/,
    'each round is logged; a failure is logged and swallowed');
  assert.match(batch, /finally\{await maintenance;await release;\}/, 'the pass waits for its maintenance');
});


test('the upkeep plans a task that never ran; once its first approval lapsed, only under a standing authorization', () => {
  const source = readFileSync(new URL('../lib/agents/development.ts', import.meta.url), 'utf8');
  const upkeep = source.slice(source.indexOf('export async function maintainDeliveryAuthorizations()'));
  // A dispatching task is read only to find the ones that never started a run or that await a dispatch claim
  // (firstRunCandidate and awaitsDispatchClaim, tested in delivery-upkeep); a submitted one only for the lost-dispatch check.
  assert.match(upkeep, /\.eq\('kind','development'\)\.in\('status',\['blocked','dispatching','submitted'\]\)/);
  assert.match(upkeep, /filter\(task=>task\.status==='blocked'\|\|\(task\.status==='dispatching'&&\(firstRunCandidate\(task\.external\)\|\|awaitsDispatchClaim\(task\.external\)\)\)\)/);
  // Revoked: never. Lapsed: only when coverage reads true; unreadable coverage leaves the task alone.
  const gate = "if(firstRunCandidate(task.external)&&(authority.revoked_at!==null||(!(Date.parse(authority.deadline)>Date.now())&&await coverage(authority)!==true)))continue;";
  const loop = upkeep.slice(upkeep.indexOf('for(const task of tasks.data){'));
  const at = loop.indexOf(gate);
  assert.ok(at > 0, 'the first-run gate is present');
  assert.ok(at < loop.indexOf('summary.inspected++;') && at < loop.indexOf("'benchmark_lifecycle_live'"), 'and comes before anything is read or prepared for the task');
  assert.equal(upkeep.split('standingAuthorization(').length - 1, 1, 'coverage is still read in one place only');
});
