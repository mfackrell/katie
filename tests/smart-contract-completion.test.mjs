import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';

// A lead decides what its workers do; the application states the facts of the contract that it knows itself. Every refused
// decision this covers had only such a fact wrong: a copied sentence, a window, a number of assignments, a size. Synthetic
// projects in the shapes of the refused decisions; no real identifiers.
const load = modules();
const {completeSmartCommands, latestDeadline} = load('@/lib/projects/smart-completion');
const {smartContractFields, smartAssignmentCapacityFields, smartPackageCapacityFields, commissioningSmartCapacity, commissioningSmartCapacityInstruction, packageContextChars, packageRepairCapacityFields, smartJsonbChars, MAX_CONTRACT_TOKENS} =
  load('@/lib/projects/smart-diagnostics');
const {canonical} = load('@/lib/projects/contract');
const plain = value => JSON.parse(JSON.stringify(value));
const NOW = Date.parse('2030-01-01T12:00:00Z');
const at = hours => new Date(NOW + hours * 3600e3).toISOString();
const PROJECT = 'Build a small browser game for one player.', LEAD = 'Deliver the approved browser game.';
const principal = {id: 'lead', kind: 'project_director', objective: LEAD, deadline: at(40), token_limit: 9000000};
const writer = {id: 'writer', parent_id: 'lead', kind: 'worker', status: 'active', agent_id: 'writer-agent', deadline: at(30), tools: ['development', 'analysis', 'research'], token_limit: 50000};
const reviewer = {id: 'reviewer', parent_id: 'lead', kind: 'worker', status: 'active', agent_id: 'reviewer-agent', deadline: at(20), tools: ['analysis'], token_limit: 40000};
const contract = (over = {}) => ({objective: 'Compare the approved rules', deliverable: 'One comparison', instruction: 'Compare every approved rule with the game.',
  parentObjective: LEAD, capability: 'analysis', acceptance: [{criterion: 'Every rule is compared', evidence: 'One line for each rule'}],
  inventory: [{item: 'The approved rules', contextChars: 3000}], estimate: {basis: 'declared_inventory', rationale: 'One bounded comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 900},
  paths: [], tokens: 20000, maxAssignments: 1, deadline: at(20), ...over});
const TARGETS = {
  research: {role: 'plan', capability: undefined, worker: writer, contextChars: 48000, contract: undefined},
  search: {role: 'work', capability: 'research', worker: writer, contextChars: 48000, contract: undefined},
  review: {role: 'review', capability: undefined, worker: reviewer, contextChars: 96000, contract: undefined},
};
// What the project permits one package: its attempts, and what one request of each role holds for a worker of 16000 characters.
const packages = (over = {}) => ({maxAttempts: 8, providerControlled: false, contextChars: role => packageContextChars(role, 16000, {profile: 'software'}, false), ...over});
const facts = (over = {}) => ({principal, projectDeadline: at(100), workers: [writer, reviewer], target: id => TARGETS[id] ?? null, packages: packages(), ...over});
const complete = (commands, over) => plain(completeSmartCommands(commands, facts(over), NOW));
// What the server checks before it stores the decision: the fields, then the numbers of one contract.
function admitted(smart, worker, role, contextChars) {
  assert.deepEqual(plain(smartContractFields(smart, LEAD, PROJECT, role, worker)), []);
  assert.deepEqual(plain(smartAssignmentCapacityFields(smart, {contextChars, deadlines: [worker.deadline, principal.deadline, at(100)]}, NOW)), []);
}
// A lead's own decisions: none of them is ever written by the application.
const own = ({objective, deliverable, instruction, acceptance, estimate: {rationale, uncertainty, seconds}}) =>
  ({objective, deliverable, instruction, acceptance, rationale, uncertainty, seconds});

test('a contract that only got the facts wrong is admitted, with every decision of its lead unchanged', () => {
  const wrong = {parentObjective: PROJECT, deadline: at(24 * 300), maxAssignments: 3, paths: ['docs/rules.md'], tokens: 100,
    estimate: {basis: 'estimated', rationale: 'One bounded comparison.', uncertainty: 'Low.', tokens: 20000, seconds: 900}};
  const given = [
    {action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract({...wrong, capability: undefined})},
    {action: 'authorize_assignment', assignmentId: 'research', smart: contract({...wrong, capability: 'research', inventory: [{item: 'Sources', contextChars: 30000}, {item: 'Rules', contextChars: 60000}]})},
    {action: 'authorize_assignment', assignmentId: 'review', smart: contract({...wrong, capability: 'writing', inventory: [{item: 'Candidate', contextChars: 90000}, {item: 'Rules', contextChars: 10000}]})},
  ];
  const copy = plain(given), done = complete(given);
  assert.deepEqual(plain(given), copy, 'the answer of the model is not written to');
  for (const [i, [worker, role, contextChars]] of [[reviewer, 'work', 48000], [writer, 'plan', 48000], [reviewer, 'review', 96000]].entries()) {
    const smart = done[i].smart;
    admitted(smart, worker, role, contextChars);
    assert.deepEqual(own(smart), own(given[i].smart));
    assert.deepEqual([smart.parentObjective, smart.capability, smart.maxAssignments, smart.paths, smart.tokens, smart.estimate.basis, smart.deadline],
      [LEAD, 'analysis', 1, [], 20000, 'declared_inventory', worker.deadline]);
    assert.deepEqual(Object.keys(done[i]).sort(), Object.keys(given[i]).sort());
  }
  // The saved assignment has one request envelope: its declared list is lowered to the room that is left, in proportion.
  const [first, second] = done[1].smart.inventory.map(x => x.contextChars);
  assert.ok(Math.abs(second / first - 2) < 0.01);
  assert.ok(smartJsonbChars(done[1].smart) + first + second <= 48000 && first + second > 40000);
});

test('a complete contract stays exactly as its lead wrote it', () => {
  const commands = [{action: 'plan', purpose: 'x'}, {action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract()},
    {action: 'authorize_assignment', assignmentId: 'review', smart: contract({tokens: 60000})}, {action: 'ready'}];
  assert.deepEqual(complete(commands), plain(commands));
  assert.equal(completeSmartCommands(commands, facts(), NOW)[0], commands[0]);
});

test('a declared size refuses assigned work only where usage is a limit; elsewhere it is lowered to the room of one request', () => {
  const command = {action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract({inventory: [{item: 'All sources', contextChars: 60000}, {item: 'The objective', contextChars: 30000}]})};
  const [{smart}] = complete([command]);
  assert.deepEqual(smart.inventory, command.smart.inventory, 'the application hides no oversized list from the lead that has to split it');
  assert.ok(smartAssignmentCapacityFields(smart, {contextChars: 48000, deadlines: []}, NOW).length);
  const asked = [], [fitted] = complete([command], {assignedContextChars: worker => { asked.push(worker.id); return 48000; }});
  const [first, second] = fitted.smart.inventory.map(x => x.contextChars);
  assert.deepEqual([asked, fitted.smart.inventory.map(x => x.item)], [['reviewer'], ['All sources', 'The objective']]);
  assert.ok(Math.abs(first / second - 2) < 0.01 && first + second > 40000);
  assert.deepEqual(plain(smartAssignmentCapacityFields(fitted.smart, {contextChars: 48000, deadlines: []}, NOW)), []);
  // A list that fits stays as its lead wrote it.
  const small = {...command, smart: contract()};
  assert.deepEqual(complete([small], {assignedContextChars: () => 48000}), plain([small]));
});

test('research reserves its search call, its answer and what it reads', () => {
  for (const [command, inventory] of [[{action: 'assign', nodeId: 'writer', capability: 'research'}, 3000], [{action: 'authorize_assignment', assignmentId: 'search'}, 20000]]) {
    const low = contract({capability: 'research', tokens: 5000, estimate: {...contract().estimate, tokens: 4000}, inventory: [{item: 'Rules', contextChars: inventory}]});
    const [{smart}] = complete([{...command, smart: low}]);
    assert.equal(smart.estimate.tokens, 8000 + 3000 + inventory / 4);
    assert.equal(smart.tokens, smart.estimate.tokens);
    const high = contract({capability: 'research', tokens: 90000, estimate: {...contract().estimate, tokens: 60000}});
    assert.deepEqual(complete([{...command, smart: high}])[0].smart.tokens, 90000, 'an estimate that covers it is kept');
  }
});

test('what the application cannot know is left as it is and refused as before', () => {
  for (const command of [
    {action: 'assign', nodeId: 'unknown', capability: 'analysis', smart: contract({parentObjective: 'x'})},
    {action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: 'text'}, {action: 'assign', nodeId: 'reviewer', capability: 'analysis'},
    {action: 'authorize_assignment', assignmentId: 'unknown', smart: contract({parentObjective: 'x'})},
    {action: 'authorize_assignment', assignmentId: 'review'},
    {action: 'commission_package', tasks: {development: contract()}},
  ]) assert.equal(completeSmartCommands([command], facts(), NOW)[0], command, JSON.stringify(command));
  // A field that only the lead can write stays missing, and the contract is refused for it alone.
  const [{smart}] = complete([{action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract({deliverable: '', estimate: {...contract().estimate, uncertainty: undefined, seconds: 0}})}]);
  assert.deepEqual(plain(smartContractFields(smart, LEAD, PROJECT, 'work', reviewer)), ['deliverable', 'estimate.uncertainty', 'estimate.seconds']);
  // Two different capabilities of assigned work are a contradiction only its lead can resolve: neither is changed.
  const [two] = complete([{action: 'assign', nodeId: 'writer', capability: 'analysis', smart: contract({capability: 'research'})}]);
  assert.deepEqual([two.capability, two.smart.capability], ['analysis', 'research']);
  assert.equal(complete([{action: 'assign', nodeId: 'writer', capability: 'development', smart: contract({capability: undefined})}])[0].smart.capability, undefined, 'no such work is assigned');
  // A window that has passed is no window: the lead's own date stays and is refused.
  const [late] = complete([{action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract({deadline: at(1)})}], {workers: [{...reviewer, deadline: at(-1)}]});
  assert.equal(late.smart.deadline, at(1));
});

test('the latest window is the earliest of the deadlines that bound the work', () => {
  assert.equal(latestDeadline([at(3), at(2), at(5)], NOW), at(2));
  for (const deadlines of [[], [at(3), null], [at(3), 'soon'], [at(3), at(-1)], [undefined]]) assert.equal(latestDeadline(deadlines, NOW), null);
});

test('an appointed worker may work as long as its lead and the project', () => {
  const appoint = {action: 'appoint', kind: 'worker', name: 'Reviewer', objective: 'Review', acceptance: ['Independent'], tools: ['analysis'], paths: [], tokens: 5, deadline: at(1)};
  assert.deepEqual(complete([appoint]), [{...appoint, deadline: at(40)}]);
  assert.deepEqual(complete([appoint], {projectDeadline: at(10)}), [{...appoint, deadline: at(10)}]);
  const manager = {...appoint, kind: 'manager', managementLevel: 'functional_director', tools: ['manage', 'analysis'], deadline: at(24 * 400)};
  assert.deepEqual(complete([manager, {...manager, deadline: undefined}]), [{...manager, deadline: at(40)}, {...manager, deadline: at(40)}], 'and so may a manager');
  assert.equal(completeSmartCommands([appoint], facts({projectDeadline: null}), NOW)[0], appoint);
});

test('a resource correction changes the resources of the exact saved contract and nothing else', () => {
  const saved = contract({tokens: 40000, deadline: at(5), estimate: {...contract().estimate, tokens: 15000}});
  const target = () => ({...TARGETS.review, contract: saved});
  const hash = createHash('sha256').update(canonical(saved)).digest('hex');
  const correct = (smart, over = {}) => complete([{action: 'authorize_assignment', assignmentId: 'review', expectedContractHash: hash, smart, ...over}], {target})[0];
  // The lead's transcript of the saved contract is not used, whatever it says.
  const changed = correct({...saved, instruction: 'A shortened transcript', objective: 'Another one', tokens: 70000, deadline: at(500), estimate: {tokens: 65000}});
  assert.deepEqual(changed, {action: 'authorize_assignment', assignmentId: 'review', expectedContractHash: hash,
    smart: {...saved, tokens: 70000, deadline: at(20), estimate: {...saved.estimate, tokens: 65000}}});
  assert.equal(correct({tokens: 10, estimate: {tokens: 30000}}).smart.tokens, 40000, 'never less than was saved');
  assert.equal(correct({tokens: 10, estimate: {tokens: 90000}}).smart.tokens, 90000, 'never less than the estimate');
  assert.deepEqual(correct(undefined).smart, {...saved, deadline: at(20)});
  // A saved research contract that held less than its own search call, answer and reading gets what they need.
  const research = contract({capability: 'research', tokens: 9000, deadline: at(5), estimate: {...contract().estimate, tokens: 9000}, inventory: [{item: 'Rules', contextChars: 20000}]});
  const researchHash = createHash('sha256').update(canonical(research)).digest('hex');
  const [raised] = complete([{action: 'authorize_assignment', assignmentId: 'search', expectedContractHash: researchHash, smart: {tokens: 9500, estimate: {tokens: 9500}}}],
    {target: () => ({...TARGETS.search, contract: research})});
  assert.deepEqual(raised.smart, {...research, tokens: 16000, deadline: at(30), estimate: {...research.estimate, tokens: 16000}});
  // Another contract than the saved one is refused by admission, not repaired.
  const other = {action: 'authorize_assignment', assignmentId: 'review', expectedContractHash: 'a'.repeat(64), smart: saved};
  assert.equal(completeSmartCommands([other], facts({target}), NOW)[0], other);
});

const spec = {requirements: ['The game works'], milestones: [{title: 'Game', contract: {path: '/game', scenarios: []}}], finalContract: {path: '/game', scenarios: []}};
const project = {deadline: at(100), max_cycles: 8, profile: 'software', spec};
const team = [writer, reviewer].map(n => ({id: n.agent_id, archived: false, config: {maxInputChars: 16000}}));
const roles = {workerId: 'writer', writerId: 'writer', reviewerId: 'reviewer'};
const capacity = ({provider = false, metered = false, contracts = []} = {}) => commissioningSmartCapacity(principal, project, [principal, writer, reviewer], team, contracts, roles, provider, NOW, metered);
const packaged = (over = {}) => ({action: 'commission_package', milestoneIndex: 0, ...roles, objective: 'Build the game', deliverables: ['The game'], interfaces: [], acceptance: ['It works'],
  paths: ['app/game/'], dependencies: [], tokens: 70000, ceilingMicrousd: 5, deadline: at(1000), maxAttempts: 20, tasks: {
    development: contract({capability: 'development', paths: ['app/game/page.tsx'], tokens: 200000, maxAssignments: 9, estimate: {...contract().estimate, tokens: 25000}, inventory: [{item: 'Rules', contextChars: 30000}]}),
    compose: contract({parentObjective: PROJECT, deadline: at(900), paths: ['x']}), review: contract({tokens: 30000, maxAssignments: 2})}, ...over});

test('a file and a directory that a package of a covered project names twice are one', () => {
  const given = packaged({paths: ['app/game/', 'lib/game/', 'app/game/']});
  given.tasks.development.paths = ['app/game/page.tsx', 'lib/game/rules.ts', 'app/game/page.tsx'];
  const read = metered => { const done = complete([given], {packages: packages({metered})})[0]; return [done.paths, done.tasks.development.paths]; };
  assert.deepEqual(read(true), [['app/game/', 'lib/game/'], ['app/game/page.tsx', 'lib/game/rules.ts']]);
  assert.deepEqual(read(false), [given.paths, given.tasks.development.paths], 'another project reads its refusal as before');
});

test('a package holds its own contracts, within what one request and the project permit', () => {
  for (const metered of [true, false]) {
    const allowed = capacity({metered}), given = packaged(), [done] = complete([given]);
    const {development, compose, review} = done.tasks;
    // The commissioned contracts of a covered project may exceed the workers' shares; those of another project are refused for them.
    const over = metered ? [] : ['worker.writer.totalContractTokens'];
    assert.deepEqual(plain(smartPackageCapacityFields(done, allowed, NOW)).map(f => f.field), over);
    assert.deepEqual([done.deadline, done.maxAttempts], [allowed.deadline, 8]);
    assert.equal(development.maxAssignments, 8); assert.equal(development.tokens, 200000);
    assert.deepEqual([development.paths, compose.paths, review.paths], [['app/game/page.tsx'], [], []], 'the exact files are the decision of the lead');
    assert.equal(done.tokens, 200000 + Math.max(60000, compose.tokens + review.tokens));
    for (const role of ['development', 'compose', 'review']) assert.deepEqual(own(done.tasks[role]), own(given.tasks[role]));
    assert.deepEqual([done.ceilingMicrousd, done.paths, done.objective, done.acceptance], [5, ['app/game/'], 'Build the game', ['It works']]);
    assert.ok(development.inventory[0].contextChars < 16000 && compose.inventory[0].contextChars === 3000);
  }
  const large = packaged({tokens: 900000});
  assert.equal(complete([large])[0].tokens, 900000, 'a package with more room keeps it');
  const trial = complete([packaged({tokens: undefined, ceilingMicrousd: undefined})], {packages: packages({providerControlled: true, ceilingMicrousd: 7})})[0];
  assert.deepEqual(['tokens' in trial, 'ceilingMicrousd' in trial], [false, false], 'a provider trial states no package tokens and no ceiling');
});

test('the worker that codes a Project Director\'s own package also writes its report', () => {
  const researcher = {...writer, id: 'researcher', agent_id: 'researcher-agent', deadline: at(10), tools: ['analysis', 'research']};
  const given = packaged({writerId: 'researcher'}), workers = [writer, researcher, reviewer];
  const named = (lead, metered) => complete([given], {principal: {...principal, kind: lead}, workers, packages: packages({metered})})[0];
  const done = named('project_director', true);
  assert.deepEqual([done.writerId, done.workerId, done.reviewerId], ['writer', 'writer', 'reviewer']);
  assert.deepEqual([done.deadline, done.tasks.compose.deadline], [reviewer.deadline, reviewer.deadline], 'the window of the three workers that do the work');
  assert.deepEqual(plain(smartContractFields(done.tasks.compose, LEAD, PROJECT, 'compose', writer)), []);
  assert.deepEqual(own(done.tasks.compose), own(given.tasks.compose));
  // A manager's package may have a writer of its own, and where usage is a limit the lead's whole answer is judged as it is.
  for (const [lead, metered] of [['manager', true], ['manager', false], ['project_director', false]]) assert.equal(named(lead, metered).writerId, 'researcher');
});

test('a package is completed from the workers it names, whichever lead commissions whichever milestone', () => {
  // The shortest answer a lead may give: no number of assignments, no paths of the roles that write nothing, no totals.
  const short = ({maxAssignments, paths, deadline, parentObjective, ...task}) => task;
  const given = packaged({milestoneIndex: 3, tokens: undefined, deadline: undefined, maxAttempts: undefined});
  given.tasks = {development: {...short(given.tasks.development), paths: ['app/game/page.tsx']}, compose: short(given.tasks.compose), review: short(given.tasks.review)};
  const [done] = complete([given]);
  assert.deepEqual([done.milestoneIndex, done.maxAttempts, done.deadline], [3, 8, reviewer.deadline], 'the earliest window of the three workers, the lead and the project');
  for (const [role, worker] of [['development', writer], ['compose', writer], ['review', reviewer]]) {
    assert.deepEqual(plain(smartContractFields(done.tasks[role], LEAD, PROJECT, role, worker)), [], role);
    assert.deepEqual([done.tasks[role].maxAssignments, done.tasks[role].deadline, done.tasks[role].parentObjective], [1, reviewer.deadline, LEAD], role);
  }
  assert.deepEqual([done.tasks.compose.paths, done.tasks.review.paths], [[], []]);
  // What composition and review keep of the package: their own contracts, and never less than a package reserves for them.
  const total = (compose, review) => complete([packaged({tokens: 1, tasks: {...given.tasks, compose: contract({tokens: compose, estimate: {...contract().estimate, tokens: compose}}),
    review: contract({tokens: review, estimate: {...contract().estimate, tokens: review}})}})])[0].tokens;
  assert.equal(total(20000, 30000), 200000 + 60000);
  assert.equal(total(50000, 30000), 200000 + 80000);
  // A number that is none is the lead's to correct, and is named.
  const malformed = complete([packaged({tasks: {...given.tasks, development: {...given.tasks.development, maxAssignments: 'many'}}})])[0].tasks.development;
  assert.equal(malformed.maxAssignments, 'many');
  assert.deepEqual(plain(smartContractFields(malformed, LEAD, PROJECT, 'development', writer)), ['maxAssignments']);
  // Without one of its workers on record nothing about the package is known.
  const unknown = packaged({reviewerId: 'nobody'});
  assert.equal(completeSmartCommands([unknown], facts(), NOW)[0], unknown);
});

test('the registered files of a game are part of every package of it, whatever files its lead lists', () => {
  const {registeredGameFiles} = load('@/lib/projects/contract'), engine = 'lib/game/engine.mjs', player = 'lib/game/player.mjs';
  // A plan without a game registers nothing, a game without a computer player only its engine.
  assert.deepEqual([null, {}, {game: null}, {game: {enginePath: engine, acceptance: {opponent: null}}}, {game: {enginePath: engine, acceptance: {}}}, {game: {enginePath: engine, acceptance: {opponent: {path: player}}}}].map(plan => plain(registeredGameFiles(plan))),
    [[], [], [], [engine], [engine], [engine, player]]);
  const listed = (paths, scope = ['app/game/'], registeredFiles = [engine, player]) => {
    const given = packaged({paths: scope}); given.tasks = {...given.tasks, development: {...given.tasks.development, paths}};
    const [done] = complete([given], {packages: packages({registeredFiles})});
    return [done.tasks.development.paths, done.paths, done.tasks.compose.paths, done.tasks.review.paths];
  };
  const files = (count, first = []) => [...first, ...Array.from({length: count - first.length}, (_, i) => `app/game/part-${i}.tsx`)];
  assert.deepEqual(listed(['app/game/page.tsx']), [['app/game/page.tsx', engine, player], ['app/game/', engine, player], [], []]);
  assert.deepEqual(listed(['app/game/page.tsx', engine], ['app/game/', 'lib/game/']), [['app/game/page.tsx', engine, player], ['app/game/', 'lib/game/'], [], []], 'the scope that holds them stays as it is');
  assert.deepEqual(listed([engine, player, 'app/game/page.tsx'], ['app/', 'lib/']), [[engine, player, 'app/game/page.tsx'], ['app/', 'lib/'], [], []]);
  // A run names at most twelve files, and a lead that lists none has not decided yet: both are refused by name, never completed by half.
  assert.deepEqual(listed(files(10))[0], [...files(10), engine, player]);
  for (const paths of [files(11), files(12), [], undefined]) assert.deepEqual(listed(paths).slice(0, 2), [paths, ['app/game/']]);
  assert.deepEqual(listed(['app/game/page.tsx'], [])[1], [], 'a scope that nobody named is not made up from the registered files');
  assert.deepEqual(listed(['app/game/page.tsx'], ['app/game/'], []), [['app/game/page.tsx'], ['app/game/'], [], []], 'other projects register no files');
});

// A scope is granted once. A coder whose scope lacks a registered file could never start a run of the game.
test('the scope of whoever codes a game holds its registered files, as far as the lead holds them itself', () => {
  const engine = 'lib/game/engine.mjs', player = 'lib/game/player.mjs', coder = 'coder', tester = 'tester';
  const granted = (paths, {nodeId = coder, scope = ['app/game/', 'lib/game/', 'tests/game/'], registeredFiles = [engine, player]} = {}) => {
    const given = {action: 'grant_scope', nodeId, paths}, [done] = complete([given], {packages: packages({registeredFiles, coders: [coder], scope})});
    assert.deepEqual([done.action, done.nodeId], ['grant_scope', nodeId]);
    return done.paths;
  };
  assert.deepEqual(granted(['app/game/']), ['app/game/', engine, player]);
  assert.deepEqual(granted(['app/game/', engine]), ['app/game/', engine, player]);
  assert.deepEqual(granted(['app/game/', 'lib/game/']), ['app/game/', 'lib/game/'], 'a directory holds its files');
  assert.deepEqual(granted(['app/game/'], {scope: ['app/game/', engine]}), ['app/game/', engine], 'a lead passes on nothing that it does not hold');
  assert.deepEqual(granted(['app/game/'], {scope: []}), ['app/game/']);
  assert.deepEqual(granted(['tests/game/'], {nodeId: tester}), ['tests/game/'], 'who does not code gets no file more');
  assert.deepEqual(granted(['app/game/'], {registeredFiles: []}), ['app/game/']);
  // A grant without a path is refused as before.
  for (const none of [[], undefined, null]) assert.deepEqual(granted(none), none);
});

test('the note of a commission says what the application does with the attempts its lead names', () => {
  for (const [metered, stored] of [[true, [8, 8, 8, 8]], [false, [8, 8, 8, 1]]]) {
    const note = commissioningSmartCapacityInstruction(capacity({metered}), NOW), shown = JSON.parse(note.slice(note.indexOf('{'), note.indexOf('. The numbers above')));
    assert.ok(note.includes('the application writes parentObjective and the deadlines itself, sets maxAttempts to at most the maxAttempts above, raises tokens to estimate.tokens * maxAssignments,'), note);
    assert.equal(shown.maxAttempts, 8);
    assert.deepEqual([undefined, 20, 8, 1].map(maxAttempts => complete([packaged({maxAttempts})], {packages: packages({metered})})[0].maxAttempts), stored);
  }
});

test('a figure above what a contract can state is written as the largest one that can be stated', () => {
  const huge = contract({tokens: 5000000000});
  for (const command of [{action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: huge}, {action: 'authorize_assignment', assignmentId: 'review', smart: huge}]) {
    const [{smart}] = complete([command]);
    assert.equal(smart.tokens, MAX_CONTRACT_TOKENS); assert.deepEqual(plain(smartContractFields(smart, LEAD, PROJECT, 'work', reviewer)), []);
  }
  assert.equal(MAX_CONTRACT_TOKENS, 999999999);
  // An estimate above it is the lead's own and is refused as before.
  const [{smart}] = complete([{action: 'assign', nodeId: 'reviewer', capability: 'analysis', smart: contract({tokens: 5000000000, estimate: {...contract().estimate, tokens: 4000000000}})}]);
  assert.deepEqual([smart.tokens, smart.estimate.tokens], [5000000000, 4000000000]);
  assert.deepEqual(plain(smartContractFields(smart, LEAD, PROJECT, 'work', reviewer)), ['estimate.tokens', 'tokens']);
  const lead = {...principal, token_limit: 2000000000}, wide = commissioningSmartCapacity(lead, project, [lead, writer, reviewer], team, [], roles, false, NOW, true);
  assert.equal(wide.workers[0].remainingSizingTokens, MAX_CONTRACT_TOKENS, 'and no lead is told that it may state more');
});

test('a package of a project whose usage is only recorded is written down with the recorded ceiling when it names none', () => {
  const ceiling = (value, over) => complete([packaged({ceilingMicrousd: value})], {packages: packages(over)})[0].ceilingMicrousd;
  for (const missing of [undefined, null, 0, -1, 'none']) {
    assert.equal(ceiling(missing, {ceilingMicrousd: 750}), 750, String(missing));
    assert.equal(ceiling(missing), missing, 'nothing recorded, nothing written');
  }
  assert.equal(ceiling(5, {ceilingMicrousd: 750}), 5);
});

test('where usage is only recorded a lead sizes against the project, and its explanations name no share', () => {
  const contracts = [{worker_id: 'writer', token_limit: 49000}];
  assert.equal(capacity({contracts}).workers[0].remainingSizingTokens, 1000);
  assert.equal(capacity({contracts, metered: true}).workers[0].remainingSizingTokens, 9000000);
  assert.throws(() => capacity({contracts: [{worker_id: 'writer', token_limit: 50000}]}), /No available committed worker sizing capacity/);
  assert.equal(capacity({contracts: [{worker_id: 'writer', token_limit: 50000}], metered: true}).metered, true);
  assert.equal('metered' in capacity(), false);
  const availability = metered => ({packageId: 'p', managerId: 'lead', available: false, limit: 'x', attempts: 1, attemptLimit: 3, ...(metered ? {metered} : {}), contracts: [{role: 'development',
    contractId: 'c', contractHash: 'h', admissions: 1, assignmentLimit: 1, packageAttemptLimit: 3, estimateSeconds: 7200, remainingSeconds: 3600, deadline: at(1), latestDeadline: at(1),
    deadlineRequired: true, estimateTokens: 900, usedTokens: 500, tokenLimit: 1000}]});
  const named = metered => plain(packageRepairCapacityFields(availability(metered), undefined, NOW)).map(f => f.field);
  assert.deepEqual(named(false), ['development.estimate.seconds', 'development.estimate.seconds(latest window)', 'development.usedTokens+estimate.tokens']);
  assert.deepEqual(named(true), ['development.estimate.seconds', 'development.estimate.seconds(latest window)']);
});
