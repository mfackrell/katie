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
function session({phase = 'research', job = null, saved = null, metered = true, evidence = {}, attention = [], share = 100000, milestone = 0} = {}) {
  const worker = (nodeId, name, agentId, tools) => ({id: nodeId, project_id: project, parent_id: root, agent_id: agentId, kind: 'worker', management_level: 'worker', name, area: name, depth: 1,
    status: 'active', decision_needed: false, objective: name + ' work', acceptance: ['The work is complete'], tools, token_limit: share, deadline: at(nodeId === reviewer ? 20 : 30), created_at: at(-9)});
  const rows = {
    work_projects: [{id: project, objective: PROJECT, team: Object.values(agent), approved_hash: SCOPE, approval_hash: SCOPE, phase, profile: 'game', deadline: at(100), milestone_index: milestone, cycles: 0, max_cycles: 8,
      active_mission_id: null, spec: {requirements: ['The game works'], milestones: [{title: 'One', contract: {path: '/game', scenarios: []}}, {title: 'Two', contract: {path: '/game', scenarios: []}}], finalContract: {path: '/game', scenarios: []}}}],
    project_organization_nodes: [{id: root, project_id: project, parent_id: null, agent_id: agent.director, kind: 'project_director', management_level: 'project_director', name: 'Project Director', area: 'general', depth: 0,
      status: 'active', decision_needed: true, objective: LEAD, acceptance: ['The game is delivered'], tools: ['manage', 'analysis', 'research', 'development'], token_limit: 900000, deadline: at(40), created_at: at(-10)},
    worker(developer, 'Developer', agent.developer, ['development', 'analysis', 'research']), worker(reviewer, 'Reviewer', agent.reviewer, ['analysis', 'research'])],
    managed_agents: Object.values(agent).map(agentId => ({id: agentId, archived: false, config: {maxInputChars: 16000}})),
    project_organization_authority: [{project_id: project, ceiling_microusd: 750}],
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
      then: ok => Promise.resolve({data: single ? values[0] ?? null : values, error: null}).then(ok)};
    return q;
  }};
  const answers = {project_provider_mode: false, project_usage_metered: metered, project_org_attention: attention, project_worker_request_correction: null, project_org_mission_reopenable: false, project_org_decide: true};
  const rpc = async (name, args) => { calls.push({name, args}); if (!(name in answers)) throw Error('Unexpected call ' + name); return answers[name]; };
  const {executeManagementClaim} = modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => db}, '@/lib/missions/store': {rpc},
    '@/lib/projects/initial-development-scope': {initialDevelopmentScopeCommand: async () => null}})('@/lib/projects/organization');
  const claim = {mission: {id: id(30), project_id: project, project_kind: 'management', calls: 0, project_evidence: {organizationNodeId: root, previousMissionId: lifecycle}},
    job: {id: id(31), agent_id: agent.director, role: 'work', lease: id(32), payload: {organizationNodeId: root}}};
  let instruction = '', input = '';
  // Runs the session with this answer. Returns the commands the database was given.
  const decide = async commands => {
    await executeManagementClaim(claim, async (_claim, text, given) => { instruction = text; input = given; return {text: JSON.stringify(commands)}; });
    return plain(calls.filter(c => c.name === 'project_org_decide').at(-1).args.p_commands);
  };
  return {rows, calls, decide, instruction: () => instruction, input: () => input};
}
const decided = s => s.calls.filter(c => c.name === 'project_org_decide').length;
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');

// A package that got only facts wrong.
const packageCommand = () => ({action: 'commission_package', milestoneIndex: 1, workerId: developer, writerId: developer, reviewerId: reviewer, objective: 'Build the second part', deliverables: ['The second part'], interfaces: [], acceptance: ['It works'], paths: ['app/game/'], dependencies: [],
  tokens: 5, tasks: {development: contract({capability: 'development', paths: ['app/game/page.tsx'], tokens: 300000, inventory: [{item: 'Rules', contextChars: 40000}]}), compose: contract({paths: ['x']}), review: contract()}});
test('a package that got only facts wrong is stored with the facts, whichever milestone it is for', async () => {
  const given = packageCommand();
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

test('a package without a ceiling of its own is refused by name where the ceiling is a limit', async () => {
  const s = session({phase: 'development', milestone: 1, metered: false});
  const task = contract({tokens: 20000});
  await assert.rejects(s.decide([{action: 'commission_package', milestoneIndex: 1, workerId: developer, writerId: developer, reviewerId: reviewer, objective: 'Build the second part', deliverables: ['The second part'], interfaces: [],
    acceptance: ['It works'], paths: ['app/game/'], dependencies: [], tasks: {development: {...task, capability: 'development', paths: ['app/game/page.tsx']}, compose: task, review: task}}]), error => {
    assert.deepEqual(plain(error.evidence.smartFields), ['ceilingMicrousd']); return true;
  });
  assert.equal(decided(s), 0);
  assert.doesNotMatch(s.instruction(), /USAGE OF THIS PROJECT IS RECORDED/);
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
  // Research under the name of an analysis: the two capabilities reach the database as the lead wrote them.
  const [, contradiction] = await s.decide([appoint, {action: 'assign', nodeId: reviewer, capability: 'analysis', smart: contract({capability: 'research', tokens: 20000})}]);
  assert.deepEqual([contradiction.capability, contradiction.smart.capability], ['analysis', 'research']);
});

test('an order is not refused for a size its lead could only guess, and its lead knows what reaches the worker', async () => {
  // The shape of most refused orders of real projects: slightly above the room, with an objective the application adds.
  const order = {action: 'assign', nodeId: reviewer, capability: 'analysis', smart: contract({parentObjective: undefined, inventory: [{item: 'The plan of assignment ' + id(90), contextChars: 24000}, {item: 'The objective', contextChars: 23500}]})};
  const s = session();
  const [stored] = await s.decide([order]);
  const sizes = stored.smart.inventory.map(x => x.contextChars);
  assert.ok(smartJsonbChars(stored.smart) + sizes[0] + sizes[1] <= 48000 && sizes[0] + sizes[1] > 46000, sizes.join());
  assert.deepEqual([stored.smart.inventory.map(x => x.item), stored.smart.instruction, stored.smart.parentObjective], [order.smart.inventory.map(x => x.item), order.smart.instruction, LEAD]);
  assert.match(s.instruction(), /name the assignment ids it needs and write every other fact into the instruction/);
  assert.match(s.instruction(), /by its full id \(a shortened id names nothing\)/);
  assert.match(s.instruction(), /for repository_review, and for no other capability, also source files of the connected repository/);
  assert.match(s.instruction(), /they are no reason to split work, whatever a general rule above says/);
  assert.match(s.instruction(), /run one after the other as you list them/);
  assert.match(s.instruction(), /you are asked again when all of them have ended or one has failed/);
  assert.match(s.instruction(), /A new assign replaces the one its worker has from an earlier decision and that has not started/);
  assert.match(s.instruction(), /One that another worker still has waiting runs after your new ones and gets their results/);
  // Where usage is a limit the lead splits the list itself, and is told so, as before.
  const limited = session({metered: false});
  const [unchanged] = await limited.decide([order]);
  assert.deepEqual(unchanged.smart.inventory, order.smart.inventory);
  assert.doesNotMatch(limited.instruction(), /WHAT THE WORKER OF AN ASSIGN RECEIVES/);
});

// One order of the reviewer that ended, with the open exception that PostgreSQL wrote about it.
function afterOrder({status = 'blocked', capability = 'analysis', metered = true, ...phase} = {}) {
  const s = session({metered, ...phase}), saved = contract({instruction: 'Compare the plan with every rule.', deadline: at(10), estimate: {basis: 'declared_inventory', rationale: 'One comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 900}, tokens: 20000, maxAssignments: 1, paths: [], capability});
  const [work, mission, job, exception] = [40, 41, 42, 43].map(id), done = status === 'completed';
  s.rows.project_organization_work = [{id: work, project_id: project, node_id: reviewer, decision_id: id(44), capability, instruction: saved.instruction, mission_id: mission, status, created_at: at(-2)}];
  s.rows.agent_missions.push({id: mission, project_id: project, project_kind: 'organization_work', status: done ? 'completed' : 'blocked', objective: saved.instruction, project_evidence: {}, deadline: at(9), team: [], repository_id: null});
  s.rows.mission_assignments.push({id: job, mission_id: mission, job_key: 'plan', role: 'work', agent_id: agent.reviewer, instruction: saved.instruction, payload: {capability}, dependencies: [], status: done ? 'completed' : 'failed', attempts: 1,
    result: done ? {text: 'Compared.'} : {detail: 'Model output incomplete'}, detail: done ? null : 'Model output incomplete', lease: null, lease_until: null, updated_at: at(-1)});
  s.rows.project_organization_assignments.push({assignment_id: job, node_id: reviewer, created_at: at(-1)});
  s.rows.project_worker_contracts.push({id: id(45), project_id: project, manager_id: root, worker_id: reviewer, target_assignment: null, package_id: null, work_id: work, role: 'work', contract: saved, token_limit: 20000});
  s.rows.project_organization_exceptions = [{id: exception, project_id: project, origin_id: reviewer, owner_id: root, reason: 'routine', detail: 'Model output incomplete', status: 'open', created_at: at(-1)}];
  return {...s, job, exception, saved};
}

test('work that a lead wants done again is a new order, whichever command it names it with', async () => {
  for (const capability of ['analysis', 'repository_review']) {
    const s = afterOrder({capability});
    s.rows.project_organization_nodes.find(n => n.id === reviewer).tools.push('repository_review');
    // The answer of a real project: the saved contract with a new estimate, its hash, and no objective of the lead.
    const {parentObjective, ...given} = {...s.saved, tokens: 30000, estimate: {...s.saved.estimate, tokens: 30000}};
    const stored = await s.decide([{action: 'authorize_assignment', assignmentId: s.job, expectedContractHash: hash(s.saved), smart: given}, {action: 'ready'}]);
    assert.deepEqual(stored.map(c => c.action), ['assign', 'ready']);
    const [again] = stored;
    assert.deepEqual([again.nodeId, again.capability, again.smart.capability, again.assignmentId, again.expectedContractHash], [reviewer, capability, capability, undefined, undefined]);
    assert.deepEqual([again.smart.parentObjective, again.smart.instruction, again.smart.tokens, again.smart.maxAssignments], [LEAD, s.saved.instruction, 30000, 1]);
    assert.equal(Date.parse(again.smart.deadline) > Date.parse(s.saved.deadline), true, 'the new order has a deadline of its own');
  }
  // Without a contract the saved one is ordered again, and another capability is the lead's decision.
  const s = afterOrder();
  assert.deepEqual((await s.decide([{action: 'authorize_assignment', assignmentId: s.job}]))[0].smart.instruction, s.saved.instruction);
  const t = afterOrder();
  const [changed] = await t.decide([{action: 'authorize_assignment', assignmentId: t.job, smart: {capability: 'research', instruction: 'Look the rules up.'}}]);
  assert.deepEqual([changed.capability, changed.smart.capability, changed.smart.instruction, changed.smart.deliverable], ['research', 'research', 'Look the rules up.', t.saved.deliverable]);
  // Where usage is a limit the command stays what it is, and is refused.
  const limited = afterOrder({metered: false});
  await assert.rejects(limited.decide([{action: 'authorize_assignment', assignmentId: limited.job, expectedContractHash: hash(limited.saved), smart: {...limited.saved, parentObjective: undefined}}]), /Correct SMART fields/);
  assert.equal(decided(limited), 0);
});

test('an exception that a lead resolves too early stays open, and the work it orders goes on', async () => {
  const again = {action: 'assign', nodeId: reviewer, capability: 'analysis', smart: contract()};
  const s = afterOrder(), early = {action: 'resolve', exceptionId: s.exception, assignmentId: s.job, evidence: 'The work is ordered again.'};
  assert.deepEqual((await s.decide([early, again, {action: 'ready'}])).map(c => c.action), ['assign', 'ready']);
  // The work that goes on may also be waiting work of the phase, or a package.
  const waiting = afterOrder({job: {dependencies: ['earlier']}});
  assert.deepEqual((await waiting.decide([{...early, exceptionId: waiting.exception, assignmentId: waiting.job}, {action: 'authorize_assignment', assignmentId: assignment, smart: contract()}])).map(c => c.action), ['authorize_assignment']);
  const building = afterOrder({phase: 'development', milestone: 1});
  assert.deepEqual((await building.decide([{...early, exceptionId: building.exception, assignmentId: building.job}, packageCommand()])).map(c => c.action), ['commission_package']);
  // Completed work resolves it, together with new orders or alone.
  for (const commands of [[again], []]) {
    const done = afterOrder({status: 'completed'}), resolve = {...early, assignmentId: done.job};
    assert.deepEqual((await done.decide([resolve, ...commands])).map(c => c.action), ['resolve', ...commands.map(c => c.action)]);
  }
  // Without new work there is nothing that could go on: the lead is told what a resolution needs.
  for (const [given, commands] of [[afterOrder(), [early]], [afterOrder(), [early, {action: 'ready'}]], [afterOrder({metered: false}), [early, again]]]) {
    await assert.rejects(given.decide(commands), /authenticated completed assignment evidence/);
    assert.equal(decided(given), 0);
  }
});

test('an order that no worker can take is refused with the reason and the workers there are', async () => {
  const smart = contract(), named = new RegExp(`Your direct workers and their tools: ${developer} \\(development, analysis, research\\); ${reviewer} \\(analysis, research\\)\\.`);
  for (const [command, reason] of [
    [{nodeId: developer, capability: 'development'}, /assign takes capability analysis, research, writing or repository_review\. Coding is ordered with commission_package/],
    [{nodeId: reviewer, capability: 'repository_review'}, /This worker does not have the tool repository_review/],
  ]) {
    const s = session(), refused = await s.decide([{action: 'assign', smart: {...smart, capability: command.capability}, ...command}]).catch(error => error);
    assert.match(refused.message, reason); assert.match(refused.message, named);
    assert.deepEqual([refused.evidence.code, refused.evidence.position, refused.evidence.action, decided(s)], ['assign_worker', 1, 'assign', 0]);
  }
  const late = session();
  late.rows.project_organization_nodes.find(n => n.id === reviewer).deadline = at(-1);
  await assert.rejects(late.decide([{action: 'assign', nodeId: reviewer, capability: 'analysis', smart}]), new RegExp(`one of your direct workers whose deadline has not passed\\. Your direct workers and their tools: ${developer} \\([a-z, ]+\\)\\.$`));
  // Writing is done with the tool analysis. A project whose usage is a limit gets the answers it had.
  const written = await session().decide([{action: 'assign', nodeId: reviewer, capability: 'writing', smart: {...smart, capability: 'writing'}}]);
  assert.equal(written[0].capability, 'writing');
  const limited = capability => session({metered: false}).decide([{action: 'assign', nodeId: capability === 'development' ? developer : reviewer, capability, smart: {...smart, capability}}]);
  await assert.rejects(limited('repository_review'), /Correct SMART fields against the contract schema: smart\.capability/);
  assert.equal((await limited('development'))[0].capability, 'development', 'PostgreSQL refuses it');
});

test('a lead can name any order that has ended or waits, and nothing else becomes one', async () => {
  const name = (s, over = {}) => [{action: 'authorize_assignment', assignmentId: s.job, ...over}, {action: 'ready'}];
  const row = s => s.rows.project_organization_work[0];
  // Completed work done again, with the contract of this very order and a new estimate that names only its tokens.
  const done = afterOrder({status: 'completed'});
  done.rows.project_worker_contracts.unshift({...done.rows.project_worker_contracts[0], id: id(46), work_id: id(47), contract: {...done.saved, instruction: 'Another order.'}});
  const [again] = await done.decide(name(done, {smart: {estimate: {tokens: 30000}}}));
  assert.deepEqual([again.action, again.smart.instruction, again.smart.estimate.tokens, again.smart.estimate.rationale], ['assign', done.saved.instruction, 30000, done.saved.estimate.rationale]);
  // An order that has not started has no assignment. Its lead sees only the id of its row.
  const waiting = afterOrder();
  Object.assign(row(waiting), {status: 'queued', mission_id: null}); waiting.job = row(waiting).id;
  assert.deepEqual((await waiting.decide(name(waiting))).map(c => [c.action, c.nodeId]), [['assign', reviewer], ['ready', undefined]]);
  // An order that runs is neither ended nor waiting, and a session of the lead is nobody's work.
  const running = afterOrder();
  row(running).status = 'running'; Object.assign(running.rows.mission_assignments.at(-1), {status: 'running', result: null, detail: null, lease: id(48), lease_until: at(1)});
  assert.equal((await running.decide([{action: 'authorize_assignment', assignmentId: running.job, smart: running.saved}]))[0].action, 'authorize_assignment', 'PostgreSQL refuses it');
  await assert.rejects(running.decide([{action: 'authorize_assignment', assignmentId: row(running).id, smart: running.saved}]), /must be an assignment of one of your direct workers/);
  const own = afterOrder(); own.job = id(49);
  own.rows.mission_assignments.push({...own.rows.mission_assignments[0], id: own.job, mission_id: id(50), agent_id: agent.director}); own.rows.agent_missions.push({...own.rows.agent_missions[0], id: id(50), project_kind: 'management', status: 'blocked'});
  own.rows.project_organization_assignments.push({assignment_id: own.job, node_id: root, created_at: at(-1)});
  for (const named of [own.job, id(51)]) await assert.rejects(own.decide([{action: 'authorize_assignment', assignmentId: named, smart: own.saved}]), /must be an assignment of one of your direct workers.*ordered with assign and its nodeId/);
});

test('the refusal of a resolution says what the lead can do', async () => {
  const s = afterOrder();
  await assert.rejects(s.decide([{action: 'resolve', exceptionId: s.exception, assignmentId: s.job, evidence: 'It is ordered again.'}, {action: 'ready'}]), /order its work again with assign, or name a completed assignment/);
  const limited = afterOrder({metered: false});
  await assert.rejects(limited.decide([{action: 'resolve', exceptionId: limited.exception, assignmentId: limited.job, evidence: 'It is ordered again.'}]), /from the reporting subtree$/);
});

test('a lead sees the newest order of each worker, not every one that failed or was replaced', async () => {
  const s = afterOrder(), [failed] = s.rows.project_organization_work, [saved] = s.rows.project_worker_contracts;
  const older = [60, 61, 62].map((n, i) => ({...failed, id: id(n), mission_id: i ? null : id(n + 10), created_at: at(-5 - i)}));
  s.rows.project_organization_work.push(...older); s.rows.project_worker_contracts.push(...older.map((w, i) => ({...saved, id: id(80 + i), work_id: w.id})));
  await s.decide([{action: 'authorize_assignment', assignmentId: s.job}]);
  const seen = JSON.parse(s.input());
  assert.deepEqual(seen.work.map(w => w.id), [failed.id]);
  assert.deepEqual(seen.workerContracts.map(c => c.work_id), [failed.id]);
});
