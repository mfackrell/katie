import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {measuredStart} from './helpers/start-measure.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {currentGamePlan} from './fixtures/current-game-project.mjs';

// A management command whose text makes a later start too large is refused in the session that can still shorten it,
// with the numbers and the text that causes them. A size that is not known refuses nothing. Synthetic identifiers only.
const HASH = 'b'.repeat(64), director = {kind: 'project_director'}, manager = {kind: 'manager'};
const contract = {path: '/pilot', scenarios: [{name: 'Move', steps: [{action: 'click', selector: '#move'}, {action: 'expectText', selector: '#state', value: 'Moved'}]}]};
const plan = () => ({name: 'Token board', summary: 'A usable board', requirements: ['Move the token.'], allowedPaths: ['app/pilot/'],
  milestones: [{title: 'Board', instruction: 'Build the board', contract}, {title: 'Reset', instruction: 'Add the reset', contract}], finalContract: contract});
const project = (over = {}) => ({id: randomUUID(), profile: 'software', objective: 'Create a token board.', clarifications: '', organization_version: 1, status: 'running', phase: 'development', milestone_index: 0,
  spec: plan(), approval_hash: HASH, approved_hash: HASH, baseline_sha: 'a'.repeat(40), verified_sha: null, preview: null, detail: null, ...over});
const strategy = (over = {}) => ({purpose: 'Deliver it', direction: 'One pilot', outcomes: ['Playable'], milestones: ['Board'], organizations: [], ...over});
const planCommand = over => ({action: 'plan', ...strategy(over), acceptance: ['The outcome is complete']});
const commission = (over = {}) => ({action: 'commission_package', milestoneIndex: 0, objective: 'Build it', deliverables: ['The board'], interfaces: [], acceptance: ['It moves'], paths: ['app/pilot/page.tsx'], dependencies: [],
  tokens: 1000, ceilingMicrousd: 1000, deadline: '2026-12-31T00:00:00Z', maxAttempts: 2, tasks: {development: {instruction: 'Write it.', paths: ['app/pilot/page.tsx']}}, ...over});

// The module is loaded once. It reads the session that runs.
let current;
const client = {
  from(table) {
    const filters = [], {p, saved, components, reads} = current, q = {select: () => q, eq: (key, value) => { filters.push([key, value]); return q; }, single: () => q, maybeSingle: () => q,
      then: (ok, no) => Promise.resolve({work_projects: () => p, project_organization_plans: () => saved, project_organization_nodes: () => filters.some(([key, value]) => key === 'status' && value === 'accepted') ? components : {id: 'root'}}[table]())
        .then(data => data instanceof Error ? {data: null, error: {message: data.message}} : {data: structuredClone(data), error: null}).then(ok, no)};
    reads.push(table);
    return q;
  },
  async rpc(name, args) {
    if (name === 'project_provider_mode') return {data: false, error: null};
    assert.equal(name, 'project_start_measure');
    current.calls.push(args);
    const sized = measuredStart(current.p, args, current.limits);
    return current.answer ? current.answer(sized, current.calls.length) : {data: sized, error: null};
  },
};
const {assertStartsFit, MANAGEMENT_INSTRUCTION} = modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => client}})('@/lib/projects/organization');
/** `saved` is the plan row of the Project Director, `components` its accepted components, `answer` replaces the measurement. */
function session(p, given = {}) {
  const s = {p, saved: strategy(), components: [], limits: {}, answer: null, calls: [], reads: [], warnings: [], ...given};
  s.check = async (principal, batch) => { const warn = console.warn; current = s; console.warn = (...args) => s.warnings.push(args); try { return await assertStartsFit(p.id, principal, batch, 'proposal'); } finally { console.warn = warn; } };
  s.refused = async (principal, batch) => { try { await s.check(principal, batch); } catch (error) { assert.equal(error.name, 'ManagementCommandRejection', error.stack); return error; } assert.fail('The commands were accepted: ' + JSON.stringify(batch).slice(0, 300)); };
  return s;
}
const refusal = (error, position, action) => assert.deepEqual([error.evidence.code, error.evidence.position, error.evidence.action, error.evidence.proposalHash, error.evidence.reason], ['smart_contract_capacity', position, action, 'proposal', error.message]);

test('a package that makes its start too large is refused with the numbers and named as the cause', async () => {
  const p = project(), s = session(p), large = commission({milestoneIndex: 1, deliverables: ['d'.repeat(11000)]});
  await s.check(manager, [{action: 'ready'}, commission()]);
  assert.deepEqual(s.calls.map(c => [c.p_kind, c.p_command?.objective]), [['development', 'Build it']]);
  for (const principal of [manager, director]) for (const batch of [[{action: 'ready'}, large], [commission(), large]]) {
    const error = await s.refused(principal, batch), [field] = error.evidence.capacityFields;
    refusal(error, 2, 'commission_package');
    assert.match(error.message, /^Start capacity exceeded: development\.objective 1\d,\d{3} of 12,000 characters \([\d,]+ over, milestone 2\)\. The proposed package causes this/);
    assert.deepEqual([error.evidence.capacityFields.length, Object.keys(field), field.field, field.limit], [1, ['field', 'actual', 'limit'], 'development.objective', 12000]);
    assert.ok(error.message.includes(`${field.actual.toLocaleString('en-US')} of 12,000`));
  }
});
test('a start that is too large without the package names the project text, with the numbers the text has to lose', async () => {
  const outcome = project({objective: 'o'.repeat(12000)}), p = project();
  for (const [name, s] of Object.entries({'the original outcome': session(outcome), 'the saved plan command': session(p, {saved: strategy({direction: 'd'.repeat(12000)})}),
    'accepted components': session(p, {components: [{id: 'c1', area: 'rules', objective: 'Rules', acceptance: [], evidence: {text: 'e'.repeat(12000)}}]})})) {
    const error = await s.refused(manager, [commission()]), [field] = error.evidence.capacityFields;
    refusal(error, 1, 'commission_package');
    assert.match(error.message, /^Start capacity exceeded: development\.objective [\d,]+ of 12,000 characters \([\d,]+ over, milestone 1\)\. The project text causes this, not the package/, name);
    assert.equal(field.actual, [...s.calls[0].p_objective].length, 'the size of the start without the package');
  }
});
test('a plan command of the Project Director is measured in the starts that repeat it', async () => {
  const long = planCommand({direction: 'd'.repeat(11000)});
  for (const [p, over] of [[project(), ['development.objective', 'development.input', 'assessment.objective']], [project({phase: 'research', spec: null, approval_hash: null, approved_hash: null, baseline_sha: null}), ['specification.objective', 'development.objective', 'development.input', 'assessment.objective']]]) {
    const s = session(p), error = await s.refused(director, [{action: 'ready'}, long]);
    refusal(error, 2, 'plan');
    assert.match(error.message, /^Start capacity exceeded: (specification|development)\.objective [\d,]+ of 12,000 characters .*The plan command causes this: every later start repeats/);
    assert.deepEqual(error.evidence.capacityFields.map(f => f.field), over, 'before the approval the plan itself is still to be written');
    assert.ok(error.evidence.capacityFields.every(f => f.actual > f.limit));
    // The starts repeat the five fields that are saved, and nothing else of the command.
    const {purpose, direction, outcomes, milestones, organizations} = long;
    assert.ok(s.calls[0].p_objective.includes(JSON.stringify({direction: {purpose, direction, outcomes, milestones, organizations}, acceptedComponents: []})));
    const fits = session(p);
    await fits.check(director, [planCommand()]);
    assert.ok(fits.calls.length > 0);
    assert.deepEqual(fits.warnings, []);
  }
  // Of several plan commands the last one is saved.
  await session(project()).check(director, [long, planCommand()]);
  refusal(await session(project()).refused(director, [planCommand(), long]), 2, 'plan');
  // Later starts repeat only the plan command of the Project Director.
  const other = session(project());
  await other.check(manager, [long]);
  assert.deepEqual([other.calls, other.reads], [[], []]);
  // An outcome that leaves no room by itself is not the fault of the command.
  await session(project({objective: 'o'.repeat(12000)})).check(director, [long]);
});
test('a package is measured with the plan command of its own batch, because both are saved together', async () => {
  // The package uses exactly the room that the short plan command leaves it, so one more character of that command is too many.
  const p = project(), measuring = await session(p).refused(manager, [commission({deliverables: ['d'.repeat(11000)]})]);
  const full = commission({deliverables: ['d'.repeat(11000 - (measuring.evidence.capacityFields[0].actual - 12000))]}), longer = strategy({direction: strategy().direction + 'd'});
  await session(p).check(director, [full]);
  // The saved plan command is longer, and the batch replaces it with the short one.
  const s = session(p, {saved: longer});
  refusal(await s.refused(director, [full]), 1, 'commission_package');
  await session(p, {saved: longer}).check(director, [planCommand(), full]);
  const both = await session(p).refused(director, [planCommand(longer), full]);
  refusal(both, 2, 'commission_package');
  assert.match(both.message, /The proposed package causes this/);
  assert.deepEqual(both.evidence.capacityFields, [{field: 'development.objective', actual: 12001, limit: 12000}]);
  // Another manager cannot replace the plan command of the Project Director.
  refusal(await session(p, {saved: longer}).refused(manager, [planCommand(), full]), 2, 'commission_package');
});
test('every package that is over is named in one refusal, each with the number of its command', async () => {
  const large = (milestoneIndex, characters) => commission({milestoneIndex, deliverables: ['d'.repeat(characters)]}), missing = {data: null, error: {message: 'connection timeout'}};
  const one = async command => (await session(project()).refused(manager, [command])), first = await one(large(0, 11000)), last = await one(large(1, 11500));
  const several = session(project()), error = await several.refused(manager, [large(0, 11000), {action: 'ready'}, commission(), large(1, 11500)]);
  // Neither the position nor the numbers of one package stand for the decision.
  refusal(error, null, 'commission_package');
  assert.equal(error.message, `command 1 ${first.message} command 4 ${last.message}`);
  assert.deepEqual(error.evidence.capacityFields, [{...first.evidence.capacityFields[0], field: 'command 1 development.objective'}, {...last.evidence.capacityFields[0], field: 'command 4 development.objective'}]);
  assert.deepEqual([several.calls.length, several.warnings], [3, []]);
  // Of several packages one is over: it is named as a single one is, with its own position.
  for (const [batch, position] of [[[large(1, 11500), commission()], 1], [[commission(), large(1, 11500)], 2]]) {
    const error = await session(project()).refused(manager, batch);
    refusal(error, position, 'commission_package');
    assert.deepEqual([error.message, error.evidence.capacityFields], [last.message, last.evidence.capacityFields]);
  }
  // A package whose size is not known hides none of the others.
  const unknown = session(project(), {answer: (sized, call) => call <= 2 ? missing : {data: sized, error: null}}), rest = await unknown.refused(manager, [large(0, 11000), large(1, 11500)]);
  refusal(rest, 2, 'commission_package');
  assert.deepEqual([rest.message, unknown.warnings.map(([, detail]) => detail.position)], [last.message, [1]]);
});
test('a size that is not known refuses nothing, says so, and is measured once more first', async () => {
  const large = commission({deliverables: ['d'.repeat(11000)]}), missing = {data: null, error: {message: '{"message":"Could not find the function public.project_start_measure"}'}};
  for (const batch of [[commission()], [large], [planCommand({direction: 'd'.repeat(11000)})], [planCommand(), large]]) {
    const s = session(project(), {answer: () => missing});
    await s.check(director, batch);
    assert.equal(s.warnings.length, batch.length);
    for (const [index, [message, detail]] of s.warnings.entries()) {
      assert.match(message, /could not be measured; it is measured again before it starts/);
      assert.deepEqual([detail.project, detail.position], [s.p.id, index + 1]);
      assert.equal(detail.reason, 'Start capacity could not be measured: Could not find the function public.project_start_measure');
    }
  }
  const s = session(project(), {answer: (sized, call) => call === 1 ? missing : {data: sized, error: null}});
  refusal(await s.refused(manager, [large]), 1, 'commission_package');
  assert.deepEqual([s.calls.length, s.warnings], [2, []]);
  // Neither an unreadable project nor an unreadable plan command is a reason to refuse.
  for (const given of [{saved: Error('timeout')}, {p: Error('timeout')}]) { const unread = session(project(), given); await unread.check(manager, [large]); assert.equal(unread.warnings.length, 1); assert.deepEqual(unread.calls, []); }
  // A command the database will refuse for another reason is left to the database.
  for (const command of [commission({milestoneIndex: 7}), commission({milestoneIndex: null})]) await session(project()).check(manager, [command]);
});
// The coding workflow reads the files of a package with rules of its own. What it would refuse stopped the project after
// the package was commissioned; now the manager corrects it in the same session.
test('a package whose files no coding run accepts is refused with the rule and the file that is missing', async () => {
  const files = (count, first = []) => [...first, ...Array.from({length: count - first.length}, (_, i) => `app/pilot/part-${i}.tsx`)];
  const of = paths => commission({paths, tasks: {development: {instruction: 'Write it.', paths}}}), {game, contract: played, allowedPaths} = gameFixture(), engine = game.enginePath;
  const software = project(), playedPlan = {...plan(), allowedPaths: [...allowedPaths, 'app/pilot/'], milestones: [{title: 'Final', instruction: 'Finish it', contract: played}], finalContract: played, game}, gameProject = project({profile: 'game', spec: playedPlan});
  for (const [p, accepted, refused] of [
    [software, [files(1), files(12), ['app/pilot/[id]/page.tsx']], {'13 files': files(13), 'no file': [], 'a route group': files(3, ['app/pilot/(board)/page.tsx']), 'a slot': files(2, ['app/pilot/@panel/page.tsx']), 'a file with a space': ['app/pilot/my page.tsx'], 'a file outside the plan': files(2, ['app/other/page.tsx']), 'a path with ..': ['app/pilot/../other/page.tsx']}],
    [gameProject, [files(5, [engine]), files(12, [engine])], {'13 files': files(13, [engine]), 'the engine file missing': files(4), 'another file beside it': files(4, [engine.replace('.ts', '.test.ts')])}]]) {
    for (const paths of accepted) for (const principal of [manager, director]) await session(p).check(principal, [{action: 'ready'}, of(paths)]);
    for (const [name, paths] of Object.entries(refused)) {
      const s = session(p), error = await s.refused(manager, [{action: 'ready'}, of(paths)]);
      assert.deepEqual([error.evidence.code, error.evidence.position, error.evidence.action, error.evidence.proposalHash, error.evidence.reason, error.evidence.smartFields, error.evidence.capacityFields], ['smart_contract_scope', 2, 'commission_package', 'proposal', error.message, ['tasks.development.paths'], undefined], name);
      assert.match(error.message, /^No coding run can start with the files of this package: .+\. tasks\.development\.paths names 1 to 12 exact files, written only with letters, digits and \. _ \/ \[ \] -/, name);
      assert.equal(error.message.endsWith(`, and the registered files of the game are among them: ${engine}.`), p === gameProject);
      assert.deepEqual(s.warnings, []);
    }
  }
  // Files and sizes are named in one refusal: of one package, and of several with the numbers of their commands.
  const large = {deliverables: ['d'.repeat(11000)]}, answer = async batch => { const {message, evidence} = await session(software).refused(manager, batch); assert.equal(evidence.reason, message); return [message, evidence.code, evidence.position, evidence.smartFields, evidence.capacityFields]; };
  const [wrong, , , paths] = await answer([of(files(13))]), [over, , , , sizes] = await answer([{...of(files(1)), ...large}]), named = [{...sizes[0], field: 'command 2 development.objective'}];
  assert.deepEqual([paths, sizes.map(f => f.field)], [['tasks.development.paths'], ['development.objective']]);
  assert.deepEqual(await answer([of(files(13)), {...of(files(1)), ...large}]), [`command 1 ${wrong} command 2 ${over}`, 'smart_contract_scope', null, ['command 1 tasks.development.paths'], named]);
  const [message, ...both] = await answer([{action: 'ready'}, {...of(files(13)), ...large}]);
  assert.deepEqual([message.startsWith(wrong + ' Start capacity exceeded: '), both[0], both[1], both[2], both[3].map(f => f.field)], [true, 'smart_contract_scope', 2, paths, ['development.objective']]);
  // The instruction states the rule that is enforced.
  const line = MANAGEMENT_INSTRUCTION.split('\n').find(text => text.startsWith('commission_package: '));
  assert.ok(line.includes('tasks.development.paths names every file the coding run may write: 1 to 12 exact files, written only with letters, digits and . _ / [ ] -, for a game with its registered files among them (game.enginePath and, with a computer player, game.acceptance.opponent.path of the approved specification); the application adds one you leave out.'));
  // A computer player is a file of its own, and the refusal names both.
  const current = currentGamePlan(), player = current.game.acceptance.opponent.path, against = project({profile: 'game', spec: current}), page = current.allowedPaths.find(path => path.endsWith('/')) + 'part.tsx';
  await session(against).check(manager, [of([page, current.game.enginePath, player])]);
  assert.ok((await session(against).refused(manager, [of([page, current.game.enginePath])])).message.endsWith(`among them: ${current.game.enginePath}, ${player}.`));
});
test('files are not blamed for a plan that no coding run accepts, and are not judged without a measurement', async () => {
  const unreadable = plan(); unreadable.milestones[0].contract = {...contract, scenarios: [{...contract.scenarios[0], name: 'Move\nit'}]};
  const thirteen = Array.from({length: 13}, (_, i) => `app/pilot/part-${i}.tsx`), command = commission({paths: thirteen, tasks: {development: {instruction: 'Write it.', paths: thirteen}}});
  await session(project({spec: unreadable})).check(manager, [command]);
  const s = session(project(), {answer: () => ({data: null, error: {message: 'timeout'}})});
  await s.check(manager, [command]);
  assert.equal(s.warnings.length, 1);
  // Paths that are no list at all are left to the database, which refuses them with its own reason.
  for (const paths of [undefined, 'app/pilot/page.tsx', null]) await session(project()).check(manager, [commission({tasks: {development: {instruction: 'Write it.', paths}}})]);
});
test('commands that start nothing are not measured', async () => {
  const s = session(project());
  for (const batch of [[], [{action: 'ready'}], [{action: 'resolve', assignmentId: randomUUID()}, {action: 'assign'}]]) await s.check(director, batch);
  assert.deepEqual([s.calls, s.reads], [[], []]);
});
