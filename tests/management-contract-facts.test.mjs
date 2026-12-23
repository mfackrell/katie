import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// Whole management sessions: what a lead answers, and what reaches the database as its decision. The unit rules are tested
// in smart-contract-completion.test.mjs; here the real session reads the project, its workers, their saved work and their
// contracts, and states the facts of each contract from them. The database is a synthetic project in memory, the model an
// answer in the shape of the refused decisions; no real identifiers.
const {canonical} = modules()('@/lib/projects/contract');
const {smartJsonbChars} = modules()('@/lib/projects/smart-diagnostics');
const plain = value => JSON.parse(JSON.stringify(value));
const HOUR = 3600e3, at = hours => new Date(Date.now() + hours * HOUR).toISOString();
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = 'Build a small browser game for one player.', LEAD = 'Deliver the approved browser game.', SCOPE = 'a'.repeat(64);
const [project, root, developer, reviewer, lifecycle, assignment, composed] = [1, 2, 3, 4, 5, 6, 7].map(id);
const agent = {director: id(12), developer: id(13), reviewer: id(14)};

const contract = (over = {}) => ({objective: 'Compare the approved rules', deliverable: 'One comparison', instruction: 'Compare every approved rule with the game.',
  parentObjective: PROJECT, capability: 'analysis', acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}],
  inventory: [{item: 'The approved rules', contextChars: 3000}], estimate: {basis: 'estimated', rationale: 'One bounded comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 900},
  tokens: 100, deadline: at(24 * 700), ...over});

// A project in the given phase: one Project Director with a developer and an independent reviewer.
// `refusal` is what PostgreSQL answers to every decision; `correction` is the resource correction it computed for a failed job;
// `unread` is a table that answers with an error.
function session({phase = 'research', job = null, saved = null, metered = true, evidence = {}, attention = [], share = 100000, milestone = 0, provider = false, refusal = null, correction = null, committed = [], reviewerDeadline = at(20), reviewerInput = 16000, unread = null} = {}) {
  const worker = (nodeId, name, agentId, tools) => ({id: nodeId, project_id: project, parent_id: root, agent_id: agentId, kind: 'worker', management_level: 'worker', name, area: name, depth: 1,
    status: 'active', decision_needed: false, objective: name + ' work', acceptance: ['The work is complete'], tools, token_limit: share, deadline: nodeId === reviewer ? reviewerDeadline : at(30), created_at: at(-9)});
  const rows = {
    work_projects: [{id: project, objective: PROJECT, team: Object.values(agent), approved_hash: SCOPE, approval_hash: SCOPE, phase, profile: 'game', deadline: at(100), milestone_index: milestone, cycles: 0, max_cycles: 8,
      active_mission_id: null, spec: {requirements: ['The game works'], milestones: [{title: 'One', contract: {path: '/game', scenarios: []}}, {title: 'Two', contract: {path: '/game', scenarios: []}}], finalContract: {path: '/game', scenarios: []}}}],
    project_organization_nodes: [{id: root, project_id: project, parent_id: null, agent_id: agent.director, kind: 'project_director', management_level: 'project_director', name: 'Project Director', area: 'general', depth: 0,
      status: 'active', decision_needed: true, objective: LEAD, acceptance: ['The game is delivered'], tools: ['manage', 'analysis', 'research', 'development'], token_limit: 900000, deadline: at(40), created_at: at(-10)},
    worker(developer, 'Developer', agent.developer, ['development', 'analysis', 'research']), worker(reviewer, 'Reviewer', agent.reviewer, ['analysis', 'research'])],
    managed_agents: Object.values(agent).map(agentId => ({id: agentId, archived: false, config: {maxInputChars: agentId === agent.reviewer ? reviewerInput : 16000}})),
    project_organization_authority: [{project_id: project, ceiling_microusd: 750}],
    project_work_packages: committed,
    agent_missions: [{id: lifecycle, project_id: project, project_kind: phase, status: 'running', objective: PROJECT, project_evidence: evidence, deadline: at(100),
      team: Object.values(agent).map(agentId => ({id: agentId, config: {maxInputChars: 16000}})), repository_id: null}],
    mission_assignments: job ? [{id: assignment, mission_id: lifecycle, job_key: 'work', role: 'work', agent_id: agent.reviewer, instruction: 'Find the sources.', payload: {}, dependencies: [], status: 'queued', attempts: 0,
      result: null, detail: null, lease: null, lease_until: null, updated_at: at(-1), ...job}] : [],
    project_organization_assignments: job ? [{assignment_id: assignment, node_id: job.agent_id === agent.developer ? developer : reviewer, created_at: at(-1)}] : [],
    project_worker_contracts: saved ? [{id: id(20), project_id: project, manager_id: root, worker_id: job.agent_id === agent.developer ? developer : reviewer, target_assignment: assignment, package_id: null, work_id: null, contract: saved, token_limit: saved.tokens}] : [],
  };
  const calls = [];
  const db = {from(table) {
    let values = structuredClone(rows[table] ?? []), single = false;
    const q = {select: () => q, order: () => q, eq(key, value) { values = values.filter(r => r[key] === value); return q; }, in(key, ids) { values = values.filter(r => ids.includes(r[key])); return q; },
      range(a, b) { values = values.slice(a, b + 1); return q; }, single() { single = true; return q; }, maybeSingle() { single = true; return q; },
      then: ok => Promise.resolve(table === unread ? {data: null, error: {message: 'connection lost'}} : {data: single ? values[0] ?? null : values, error: null}).then(ok)};
    return q;
  }};
  const answers = {project_provider_mode: provider, project_usage_metered: metered, project_org_attention: attention, project_worker_request_correction: correction, project_org_mission_reopenable: false, project_org_decide: true};
  const rpc = async (name, args) => {
    calls.push({name, args}); if (!(name in answers)) throw Error('Unexpected call ' + name);
    if (name === 'project_org_decide' && refusal) throw Error(refused(refusal));
    return answers[name];
  };
  const {executeManagementClaim} = modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => db}, '@/lib/missions/store': {rpc},
    '@/lib/projects/initial-development-scope': {initialDevelopmentScopeCommand: async () => null}})('@/lib/projects/organization');
  const claim = {mission: {id: id(30), project_id: project, project_kind: 'management', calls: 0, project_evidence: {organizationNodeId: root, previousMissionId: lifecycle}},
    job: {id: id(31), agent_id: agent.director, role: 'work', lease: id(32), payload: {organizationNodeId: root}}};
  let instruction = '';
  // Runs the session with this answer. Returns the commands the database was given.
  const decide = async commands => {
    await executeManagementClaim(claim, async (_claim, text) => { instruction = text; return {text: JSON.stringify(commands)}; });
    return plain(calls.filter(c => c.name === 'project_org_decide').at(-1).args.p_commands);
  };
  return {rows, calls, decide, instruction: () => instruction};
}
const decided = s => s.calls.filter(c => c.name === 'project_org_decide').length;
const refused = message => 'Mission state operation failed: ' + JSON.stringify({code: 'P0001', details: null, hint: null, message});
const TOO_LARGE = 'SMART estimated workload exceeds single-worker context, resources or execution window; decompose before dispatch';
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');

test('a package that got only facts wrong is stored with the facts, whichever milestone it is for', async () => {
  const roles = {workerId: developer, writerId: developer, reviewerId: reviewer};
  const given = {action: 'commission_package', milestoneIndex: 1, ...roles, objective: 'Build the second part', deliverables: ['The second part'], interfaces: [], acceptance: ['It works'], paths: ['app/game/'], dependencies: [],
    tokens: 5, tasks: {development: contract({capability: 'development', paths: ['app/game/page.tsx'], tokens: 300000, inventory: [{item: 'Rules', contextChars: 40000}]}), compose: contract({paths: ['x']}), review: contract()}};
  const s = session({phase: 'development', milestone: 1});
  const [stored, ready] = await s.decide([given, {action: 'ready'}]);
  assert.deepEqual(ready, {action: 'ready'});
  const end = s.rows.project_organization_nodes[2].deadline;
  assert.deepEqual([stored.milestoneIndex, stored.maxAttempts, stored.deadline, stored.ceilingMicrousd], [1, 8, end, 750]);
  // 300000 tokens are more than the share of 100000 the developer was appointed with: recorded, not refused.
  assert.equal(stored.tokens, 300000 + 60000);
  for (const role of ['development', 'compose', 'review']) {
    const smart = stored.tasks[role], before = given.tasks[role];
    assert.deepEqual([smart.parentObjective, smart.deadline, smart.maxAssignments, smart.estimate.basis], [LEAD, end, 1, 'declared_inventory'], role);
    assert.deepEqual([smart.objective, smart.instruction, smart.deliverable, smart.acceptance, smart.estimate.rationale], [before.objective, before.instruction, before.deliverable, before.acceptance, before.estimate.rationale], role);
    assert.ok(smartJsonbChars(smart) + smart.inventory[0].contextChars <= 48000, role);
  }
  assert.deepEqual([stored.tasks.development.paths, stored.tasks.compose.paths, stored.tasks.review.paths], [['app/game/page.tsx'], [], []]);
  assert.match(s.instruction(), /USAGE OF THIS PROJECT IS RECORDED, NOT LIMITED/);
});

test('a package without a ceiling of its own is refused by name where the ceiling is a limit or cannot be read', async () => {
  const task = contract({tokens: 20000});
  // Only the answer true makes usage a record; without one, or without the recorded ceiling, the lead is asked for the figure.
  for (const [options, told] of [[{metered: false}, false], [{metered: null}, false], [{metered: true, unread: 'project_organization_authority'}, true]]) {
    const s = session({phase: 'development', milestone: 1, ...options});
    await assert.rejects(s.decide([{action: 'commission_package', milestoneIndex: 1, workerId: developer, writerId: developer, reviewerId: reviewer, objective: 'Build the second part', deliverables: ['The second part'], interfaces: [],
      acceptance: ['It works'], paths: ['app/game/'], dependencies: [], tasks: {development: {...task, capability: 'development', paths: ['app/game/page.tsx']}, compose: task, review: task}}]), error => {
      assert.deepEqual(plain(error.evidence?.smartFields), ['ceilingMicrousd'], JSON.stringify(options) + ' ' + error.message); return true;
    });
    assert.equal(decided(s), 0);
    assert.equal(/USAGE OF THIS PROJECT IS RECORDED/.test(s.instruction()), told);
  }
});

const packaged = (over = {}, task = {}) => ({action: 'commission_package', milestoneIndex: 1, workerId: developer, writerId: developer, reviewerId: reviewer, objective: 'Build the part', deliverables: ['The part'], interfaces: [],
  acceptance: ['It works'], paths: ['app/game/'], dependencies: [], tokens: 90000, ceilingMicrousd: 500,
  tasks: {development: contract({capability: 'development', paths: ['app/game/page.tsx'], tokens: 20000}), compose: contract(task), review: contract(task)}, ...over});

test('a package for a later milestone states the room its workers have until that milestone is current', async () => {
  // PostgreSQL gives the room of the assembled evidence only to the package of the current milestone.
  const s = session({phase: 'development', milestone: 0, reviewerInput: 12000});
  // The reviewer was appointed later and is not in the team the project started with. Its own limit counts.
  s.rows.work_projects[0].team = [agent.director, agent.developer];
  const [now, later] = await s.decide([packaged({milestoneIndex: 0}, {inventory: [{item: 'Rules', contextChars: 40000}]}), packaged({}, {inventory: [{item: 'Rules', contextChars: 40000}]})]);
  for (const [role, room] of [['compose', 16000], ['review', 12000]]) {
    assert.equal(now.tasks[role].inventory[0].contextChars, 40000, role);
    const smart = later.tasks[role], used = smartJsonbChars(smart) + smart.inventory[0].contextChars;
    assert.ok(used <= room && used > room - 100, role + ' holds ' + used);
  }
});

test('a refused size is named for the contract that was over, whichever commands the decision holds', async () => {
  const large = contract({instruction: 'x'.repeat(4900), acceptance: Array.from({length: 40}, () => ({criterion: 'c'.repeat(250), evidence: 'e'.repeat(250)}))});
  const s = session({phase: 'development', milestone: 0, refusal: TOO_LARGE});
  const fits = packaged({milestoneIndex: 0}), over = packaged({}, large);
  await assert.rejects(s.decide([fits, over]), error => {
    const {code, position, action, capacityFields} = plain(error.evidence);
    assert.deepEqual([code, position, action], ['smart_contract_capacity', 2, 'commission_package']);
    assert.ok(capacityFields.some(f => f.field === 'tasks.compose.contextChars' && f.limit === 16000 && f.actual > 16000), JSON.stringify(capacityFields));
    return true;
  });
  await assert.rejects(s.decide([over, over]), error => {
    assert.equal(error.evidence.position, null);
    assert.deepEqual([...new Set(plain(error.evidence.smartFields).map(f => f.split(' ').slice(0, 2).join(' ')))], ['command 1', 'command 2']);
    return true;
  });
});

test('where usage is a limit, a lead keeps the lower number of attempts it chose and reads what its share has left', async () => {
  for (const [options, attempts] of [[{metered: false}, 2], [{metered: false, provider: true}, 2], [{metered: true}, 8]]) {
    const s = session({phase: 'development', milestone: 1, ...options});
    const [stored] = await s.decide([packaged({maxAttempts: 2})]);
    assert.equal(stored.maxAttempts, attempts, JSON.stringify(options));
  }
  const highest = session({phase: 'development', milestone: 1, metered: false});
  assert.equal((await highest.decide([packaged({maxAttempts: 20})]))[0].maxAttempts, 8);
  // 900000 tokens of the lead, 850000 of them committed: the 80000 that the application wrote do not fit.
  const s = session({phase: 'development', milestone: 1, metered: false, refusal: 'Package resources exceed delegated authority',
    committed: [{id: id(40), project_id: project, manager_id: root, milestone_index: 0, token_limit: 850000}]});
  await assert.rejects(s.decide([packaged({tokens: 1, ceilingMicrousd: 9000})]), error => {
    assert.equal(error.evidence.code, 'package_resources');
    assert.deepEqual(plain(error.evidence.capacityFields), [{field: 'tokens', actual: 80000, limit: 50000}, {field: 'ceilingMicrousd', actual: 9000, limit: 750}]);
    return true;
  });
});

test('a package that names an unusable worker is refused for that worker, not for the facts it could not be completed with', async () => {
  // A manager of its own is a direct report, but no worker; the other worker's window is over.
  const s = session({phase: 'development', milestone: 1, reviewerDeadline: at(-1)}), manager = id(8);
  s.rows.project_organization_nodes.push({...s.rows.project_organization_nodes[1], id: manager, agent_id: id(15), kind: 'manager', management_level: 'functional_director', tools: ['manage', 'analysis']});
  await assert.rejects(s.decide([packaged({writerId: manager}, {deliverable: ''})]), error => {
    assert.deepEqual(plain(error.evidence.smartFields), ['writerId', 'reviewerId', 'tasks.compose.deliverable', 'tasks.review.deliverable']);
    assert.match(error.message, /writerId, reviewerId: name active direct workers of yours whose deadline has not passed$/);
    return true;
  });
  assert.equal(decided(s), 0);
});

test('a correction the application computed keeps the refusal of PostgreSQL as its record, and a lead reads its own by name', async () => {
  // The owner's resume of a project without a standing authorization recognises exactly this record.
  const REFUSAL = 'Resource amendment exceeds existing authority or has execution evidence';
  const saved = contract({parentObjective: LEAD, tokens: 15000, deadline: at(5), maxAssignments: 1, paths: [], estimate: {...contract().estimate, basis: 'declared_inventory', tokens: 15000}});
  const failed = {status: 'failed', result: {detail: 'Native request denied', admissionDenied: true}, detail: 'Native request denied'};
  const correction = {assignmentId: assignment, workerId: reviewer, contractId: id(20), expectedContractHash: hash(saved), resources: {tokens: 21750, estimatedTokens: 21750, deadline: at(5)}};
  const computed = session({job: failed, saved, metered: false, correction, refusal: REFUSAL});
  await assert.rejects(computed.decide([]), error => { assert.equal(error.message, refused(REFUSAL)); assert.equal(error.evidence, undefined); return true; });
  assert.deepEqual([decided(computed), computed.instruction()], [1, ''], 'no model was asked');
  const asked = session({job: {}, saved, metered: false, attention: [{manager_id: root, assignment_id: assignment, reason: 'returned_assignment'}], refusal: REFUSAL});
  await assert.rejects(asked.decide([{action: 'authorize_assignment', assignmentId: assignment, expectedContractHash: hash(saved), smart: {...saved, tokens: 21750}}]),
    error => { assert.deepEqual([error.evidence.code, error.message], ['resource_amendment', REFUSAL]); return true; });
});

test('a resource correction is stored as the saved contract with its new resources, whatever the lead transcribed', async () => {
  const saved = contract({parentObjective: LEAD, tokens: 40000, deadline: at(5), maxAssignments: 1, paths: [], estimate: {...contract().estimate, basis: 'declared_inventory', tokens: 15000}});
  const s = session({job: {}, saved, attention: [{manager_id: root, assignment_id: assignment, reason: 'returned_assignment'}]});
  const [stored] = await s.decide([{action: 'authorize_assignment', assignmentId: assignment, expectedContractHash: hash(saved),
    smart: {...saved, objective: 'Another objective', instruction: 'A shortened transcript', acceptance: [], tokens: 70000, estimate: {tokens: 65000}}}]);
  assert.equal(stored.expectedContractHash, hash(saved));
  assert.deepEqual(stored.smart, {...plain(saved), tokens: 70000, deadline: s.rows.project_organization_nodes[2].deadline, estimate: {...plain(saved.estimate), tokens: 65000}});
});

test('saved research work is commissioned as research, although its lead wrote another capability', async () => {
  const s = session({job: {payload: {capability: 'research'}}});
  const [stored] = await s.decide([{action: 'authorize_assignment', assignmentId: assignment, smart: contract({capability: 'analysis', tokens: 5000, estimate: {...contract().estimate, tokens: 4000}, inventory: [{item: 'Rules', contextChars: 20000}]})}]);
  // One search call, its answer and what it reads: the figures that were refused again and again.
  assert.deepEqual([stored.smart.capability, stored.smart.estimate.tokens, stored.smart.tokens], ['research', 16000, 16000]);
});

test('the specification of a game may declare what its request really holds', async () => {
  const inventory = [{item: 'The approved research', contextChars: 60000}];
  const job = {job_key: 'compose', role: 'compose', agent_id: agent.developer, instruction: 'Write the specification.'};
  const game = session({phase: 'specification', job, evidence: {projectProfile: 'game'}});
  const [stored] = await game.decide([{action: 'authorize_assignment', assignmentId: assignment, smart: contract({inventory})}]);
  assert.deepEqual(stored.smart.inventory, inventory);
  // Another project's request holds less: the declared size is lowered to it, because the saved work cannot be split.
  const other = session({phase: 'specification', job, evidence: {projectProfile: 'software'}});
  const [fitted] = await other.decide([{action: 'authorize_assignment', assignmentId: assignment, smart: contract({inventory})}]);
  const declared = fitted.smart.inventory[0].contextChars;
  assert.ok(declared > 40000 && smartJsonbChars(fitted.smart) + declared <= 48000, String(declared));
});

test('work that contradicts itself is refused as before, and an appointment lasts as long as its lead', async () => {
  const s = session();
  const appoint = {action: 'appoint', kind: 'manager', managementLevel: 'functional_director', name: 'Delivery', area: 'delivery', objective: 'Lead the delivery', acceptance: ['Delivered'], tools: ['manage', 'analysis'], paths: [], tokens: 5, deadline: at(24 * 700)};
  const [stored, assigned] = await s.decide([appoint, {action: 'assign', nodeId: reviewer, capability: 'analysis', smart: contract({capability: undefined})}]);
  assert.deepEqual(stored, {...appoint, deadline: s.rows.project_organization_nodes[0].deadline});
  assert.deepEqual([assigned.capability, assigned.smart.capability, assigned.smart.deadline], ['analysis', 'analysis', s.rows.project_organization_nodes[2].deadline]);
  // Research under the name of an analysis: only the lead knows which is meant, so it is told which field to settle.
  await assert.rejects(s.decide([appoint, {action: 'assign', nodeId: reviewer, capability: 'analysis', smart: contract({capability: 'research', tokens: 20000})}]), error => {
    assert.deepEqual([error.evidence.position, plain(error.evidence.smartFields)], [2, ['smart.capability']]); return true;
  });
  assert.equal(decided(s), 1);
});
