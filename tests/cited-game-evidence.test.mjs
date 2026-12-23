import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// A development starts with a copy of its approved game while that fits its evidence. A larger game is cited, and so is the
// browser contract of every milestone. Every request is built from the approved plan itself.
const at = {db: null}, load = modules({'@/lib/data/supabase/admin': {getSupabaseAdminClient: () => at.db}, '@/lib/projects/organization': {organizationProjectEvidence: async () => ({})}});
const {citedGame, developmentRequestEvidence, jsonbTextSize: size, storedGameEvidence, GAME_COPY_LIMIT} = load('@/lib/projects/game-evidence'), {digest} = load('@/lib/projects/contract');
const capacity = load('@/lib/projects/start-capacity'), {approvedPlan} = load('@/lib/projects/store');
const clone = value => JSON.parse(JSON.stringify(value)), HASH = 'b'.repeat(64), SHA = 'a'.repeat(40);
// The fixture with a board of eight rows in every expected state, unicode, empty containers, numbers and keys named like a citation.
const gameOf = boards => {
  const {game, contract, allowedPaths} = gameFixture(), row = i => '.b.w'.repeat(2).slice(i % 4) + '♟'.repeat(i % 4);
  for (let i = 0; i < boards; i++) game.acceptance.scenarios.push({...clone(game.acceptance.scenarios[0]), id: 'board-' + i, steps: Array.from({length: 4}, (_, step) => (
    {action: {type: 'move', source: {sha256: 'x', source: null}, at: step}, expectedState: {board: Array.from({length: 8}, (_, r) => row(r + step + i)), captured: step ? [step, -1.5e-7] : [], winner: null, meta: {}}}))});
  return {game, contract, allowedPaths};
};
const projectOf = (boards, over = {}) => { const {game, contract, allowedPaths} = gameOf(boards); return {id: randomUUID(), profile: 'game', objective: 'Build the game.', clarifications: '', organization_version: 1, status: 'running', phase: 'development',
  milestone_index: 0, spec: {name: 'Game', summary: 'A game', requirements: ['Move.'], allowedPaths, milestones: [{title: 'Final', instruction: 'Finish the game', contract}], finalContract: contract, game}, approval_hash: HASH, approved_hash: HASH, baseline_sha: SHA, verified_sha: null, ...over}; };
const evidenceOf = (p, findings = null) => capacity.developmentStart(p, 'SOURCE', findings).evidence;
const never = () => assert.fail('nothing needs to be read');

test('a start repeats its game up to the exact limit of a copy, and cites a larger one', async () => {
  assert.equal(GAME_COPY_LIMIT, 29000);
  const small = projectOf(2), large = projectOf(120);
  assert.equal(evidenceOf(small).gameContract, small.spec.game);
  const {gameContract, ...others} = evidenceOf(large);
  assert.deepEqual(gameContract, {source: 'server-owned work_projects.spec.game', sha256: digest(large.spec.game)});
  assert.deepEqual(Object.keys(others), ['approvedMilestone', 'approvedScopeHash']);
  assert.ok(size({gameContract: large.spec.game, ...others}) > 40000 && size(evidenceOf(large)) < 2000);
  // Findings count like every other text: one character more than fits beside a copy, and the game is cited.
  const room = GAME_COPY_LIMIT - size(evidenceOf(small, ''));
  assert.equal(size(evidenceOf(small, 'x'.repeat(room))), GAME_COPY_LIMIT);
  assert.equal(evidenceOf(small, 'x'.repeat(room)).gameContract, small.spec.game);
  assert.deepEqual(evidenceOf(small, 'x'.repeat(room + 1)).gameContract, citedGame(small.spec.game));
  const without = {gameContract: null, note: 'x'.repeat(30000)};
  assert.equal(storedGameEvidence(without), without, 'nothing is cited where there is no game');
  // The size of a cited start does not depend on the number of scenarios.
  assert.equal(size(evidenceOf(large)), size(evidenceOf(projectOf(200))));
});

test('a cited game opens to the evidence that a copy gives; a copy and evidence without a game stay as they are, without any read', async () => {
  for (const boards of [120, 200]) {
    const p = projectOf(boards), stored = clone(evidenceOf(p, 'A finding.')), reads = [];
    const opened = await developmentRequestEvidence(stored, p.id, async id => { reads.push(id); return clone(p.spec); });
    assert.equal(JSON.stringify(opened), JSON.stringify({...stored, gameContract: p.spec.game}));
    assert.deepEqual([reads, stored.gameContract.source], [[p.id], 'server-owned work_projects.spec.game'], 'one read, and the stored evidence is not changed');
  }
  for (const other of [evidenceOf(projectOf(2)), null, undefined, {}, 'text', {priorProject: {}}, {gameContract: null}]) assert.equal(await developmentRequestEvidence(other, 'p', never), other);
});

test('a citation that is not exactly the one of the approved game stops', async () => {
  const p = projectOf(120), stored = clone(evidenceOf(p));
  assert.deepEqual((await developmentRequestEvidence(clone(stored), p.id, async () => clone(p.spec))).gameContract, clone(p.spec.game), 'the citation of the approved game opens');
  const open = (evidence, game = p.spec.game, id = p.id) => developmentRequestEvidence(evidence, id, async () => clone({...p.spec, game})), refused = /not its approved one/;
  for (const [name, change] of Object.entries({
    'another hash': cited => { cited.sha256 = '0'.repeat(64); }, 'no hash': cited => { delete cited.sha256; }, 'another source': cited => { cited.source = 'project_runs'; }, 'an empty source': cited => { cited.source = null; },
    'an added key': cited => { cited.note = ''; }, 'a citation in the citation': cited => { cited.sha256 = clone(cited); }})) {
    const evidence = clone(stored); change(evidence.gameContract); await assert.rejects(open(evidence), refused, name);
  }
  for (const [name, change] of Object.entries({'a changed rule': game => { game.rules.rules[0].description += '.'; }, 'one changed cell': game => { game.acceptance.scenarios.at(-1).steps[0].expectedState.board[0] = '........'; }, 'one scenario less': game => { game.acceptance.scenarios.pop(); }})) {
    const game = clone(p.spec.game); change(game); await assert.rejects(open(clone(stored), game), refused, name);
  }
  // Nothing writes another form. If a later release did and this one ran again, the request stops instead of judging without the game.
  const {source, sha256} = stored.gameContract, {enginePath, rules, acceptance} = p.spec.game;
  for (const [name, gameContract] of Object.entries({'a text': source, 'a number': 1, 'a list': [stored.gameContract], 'an empty object': {}, 'only the hash': {sha256}, 'another reference': {ref: source, sha256}, 'another spelling': {Source: source, sha256},
    'a game without its engine': {rules, acceptance}, 'a game without its rules': {enginePath, acceptance}, 'a game without its scenarios': {enginePath, rules}})) await assert.rejects(open({...stored, gameContract}), refused, name);
  // A game to which a later release adds a key is still the complete game.
  const more = {...stored, gameContract: {...p.spec.game, version: 2}}; assert.equal(await developmentRequestEvidence(more, p.id, never), more);
  await assert.rejects(open(clone(stored), null), refused, 'a project without a game');
  await assert.rejects(developmentRequestEvidence(clone(stored), p.id, async () => null), refused, 'a project without a plan');
  for (const id of [null, undefined, '']) await assert.rejects(developmentRequestEvidence(clone(stored), id, never), refused, 'a mission without a project');
  await assert.rejects(developmentRequestEvidence(clone(stored), p.id, async () => { throw Error('fetch failed'); }), /fetch failed/);
});

// Software: the milestone holds the hash of its browser contract, and a request holds the contract as well.
const software = (steps = 3) => {
  const contract = name => ({path: '/board', scenarios: [{name, steps: Array.from({length: steps}, (_, i) => ({action: 'expectText', selector: '#cell-' + i, value: '♟'.repeat(i % 4) + '.b'}))}]});
  const p = projectOf(0, {profile: 'software'});
  p.spec = {name: 'Board', summary: 'A board', requirements: ['Move.'], allowedPaths: ['app/board/'], milestones: ['Board', 'Moves', 'Reset'].map(title => ({title, instruction: `Build ${title}`, contract: contract(title)})), finalContract: contract('Reset')};
  return p;
};
test('the browser contract that a software milestone cites is in its requests, and its start does not grow with it', async () => {
  for (const milestone_index of [0, 1, 2]) for (const steps of [3, 100]) {
    const p = Object.assign(software(steps), {milestone_index}), stored = clone(evidenceOf(p, 'A finding.')), before = clone(stored), reads = [];
    const opened = await developmentRequestEvidence(stored, p.id, async id => { reads.push(id); return clone(p.spec); });
    assert.equal(JSON.stringify(opened), JSON.stringify({...stored, approvedMilestone: {...stored.approvedMilestone, browserContract: p.spec.milestones[milestone_index].contract}}));
    assert.deepEqual([reads, stored], [[p.id], before], 'one read, and the stored evidence is not changed');
    assert.equal(size(stored), size(evidenceOf(Object.assign(software(3), {milestone_index}), 'A finding.')));
  }
  // The missions of an earlier release repeat their contract in the objective and cite nothing.
  for (const other of [{approvedScopeHash: HASH}, {approvedMilestone: null}, {approvedMilestone: {index: 0, title: 'Board'}}, {approvedMilestone: {index: 0, browserContractHash: null}}]) assert.equal(await developmentRequestEvidence(other, 'p', never), other);
  // A game repeats those steps in its scenarios.
  const game = projectOf(2), copy = clone(evidenceOf(game));
  assert.equal(typeof copy.approvedMilestone.browserContractHash, 'string');
  assert.equal(await developmentRequestEvidence(copy, game.id, never), copy);
});
test('a browser contract that is not exactly the one the milestone cites stops the request', async () => {
  const p = software(), stored = clone(evidenceOf(p)), refused = /^Error: The browser contract cited by this development is not its approved one$/;
  const open = (change, spec = p.spec, id = p.id) => { const evidence = clone(stored); change?.(evidence.approvedMilestone); return developmentRequestEvidence(evidence, id, async () => clone(spec)); };
  assert.deepEqual((await open()).approvedMilestone.browserContract, clone(p.spec.milestones[0].contract));
  for (const [name, change] of Object.entries({'another hash': m => { m.browserContractHash = '0'.repeat(64); }, 'an empty hash': m => { m.browserContractHash = ''; }, 'another milestone': m => { m.index = 1; }, 'a milestone the plan has not': m => { m.index = 3; },
    'a milestone below the first': m => { m.index = -1; }, 'no milestone': m => { delete m.index; }, 'a name for a milestone': m => { m.index = 'length'; }})) await assert.rejects(open(change), refused, name);
  for (const [name, change] of Object.entries({'one changed value': spec => { spec.milestones[0].contract.scenarios[0].steps.at(-1).value += '.'; }, 'one step less': spec => { spec.milestones[0].contract.scenarios[0].steps.pop(); },
    'another path': spec => { spec.milestones[0].contract.path = '/other'; }, 'the milestones in another order': spec => { spec.milestones.reverse(); }, 'no milestone': spec => { spec.milestones = []; }})) {
    const spec = clone(p.spec); change(spec); await assert.rejects(open(null, spec), refused, name);
  }
  await assert.rejects(open(null, null), refused, 'a project without a plan');
  for (const id of [null, undefined, '']) await assert.rejects(developmentRequestEvidence(clone(stored), id, never), refused, 'a mission without a project');
  await assert.rejects(developmentRequestEvidence(clone(stored), p.id, async () => { throw Error('fetch failed'); }), /fetch failed/);
});

test('the approved plan is read from its project, and a read that fails says why', async () => {
  const asked = [], answer = {data: {spec: {name: 'Game', game: {rules: 1}}}, error: null};
  at.db = {from: table => ({select: columns => ({eq: (column, value) => ({maybeSingle: async () => { asked.push([table, columns, column, value]); return answer; }})})})};
  assert.deepEqual(await approvedPlan('p1'), {name: 'Game', game: {rules: 1}});
  assert.deepEqual(asked, [['work_projects', 'spec', 'id', 'p1']]);
  for (const data of [null, {spec: null}]) { answer.data = data; assert.equal(await approvedPlan('p1'), null); }
  answer.error = {message: 'connection timeout'};
  await assert.rejects(approvedPlan('p1'), /^Error: Approved plan unavailable: connection timeout$/);
});

// The request for the report holds the findings beside the milestone and the receipts, so a cited game does not give them its room.
test('the findings of a repair get what their start leaves, at most 6,000 characters, and the start fits with them', () => {
  const text = 'TARGETED REPAIR ONLY. Preserve the approved scope and the verified prior milestones. Fix these findings:\n1. ', json = value => JSON.stringify(value).length - 2;
  const pack = (p, findings) => {
    const measure = given => { const chars = size(evidenceOf(p, given)); return {version: 1, fits: chars <= 30000, checks: [{name: 'development.evidence', chars, limit: 30000}]}; };
    const packed = capacity.packFindings(findings, measure('x'.repeat(6000)));
    return {packed, fits: measure(packed).fits, cited: Boolean(evidenceOf(p, packed).gameContract?.source)};
  };
  // A start with this many characters of evidence before its findings.
  const filled = (p, chars, before = p => evidenceOf(p, '')) => { p.spec.milestones[0].instruction += 'z'.repeat(chars - size(before(p))); assert.equal(size(before(p)), chars); return p; };
  // Without findings this start holds a copy of its game, and few characters fit beside it. A cited game leaves them 5,000.
  const beside = filled(projectOf(2), 25000, p => ({...evidenceOf(p, ''), gameContract: citedGame(p.spec.game)}));
  assert.equal(evidenceOf(beside, '').gameContract, beside.spec.game);
  assert.ok(30000 - size(evidenceOf(beside, '')) < 2500);
  for (const [p, room, cited] of [[projectOf(2), 6000, false], [beside, 5000, true], [projectOf(200), 6000, true], [filled(projectOf(200), 28500), 1500, true], [software(), 6000, false], [filled(software(), 28500), 1500, false]]) {
    const full = '"\n'.repeat(200), rest = room - json(text + full);
    const exact = pack(p, [full + 'x'.repeat(rest)]);
    assert.deepEqual([json(exact.packed), exact.fits, exact.cited], [room, true, cited], 'a copy that has no room for its findings becomes a citation');
    const over = pack(p, ['Short.', full + 'x'.repeat(rest)]);
    assert.deepEqual([over.packed.endsWith('1. Short.\n1 of 2 findings are not shown, because this start has no room for them. The complete list is saved with the repair. The ones not shown begin:\n2. ' + '" '.repeat(48) + '"…'), over.fits], [true, true]);
  }
});
