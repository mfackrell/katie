import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {projectMarker} from '../scripts/project-context.mjs';

// A coding run reads the browser contract of its milestone with rules of its own. A plan that broke one of them was
// approved, and then no coding run could start. Now the writer of the plan gets it back.
const load = modules({'@/lib/projects/organization': {organizationProjectEvidence: async () => ({})}});
const {validateProjectPlan, specificationView, canonical, SPECIFICATION_LIMIT, GAME_SPECIFICATION_LIMIT} = load('@/lib/projects/contract'), {developmentBinding, projectMarkerContext} = load('@/lib/projects/start-capacity');
const contract = () => ({path: '/counter', scenarios: [{name: 'browser', steps: [{action: 'goto', path: '/counter'}, {action: 'fill', selector: '#name', value: 'Ann'}, {action: 'click', selector: '#increment'},
  {action: 'expectVisible', selector: '#count'}, {action: 'expectText', selector: '#count', value: '1'}]}]});
function plan(profile) {
  const {game, allowedPaths} = gameFixture();
  game.acceptance.scenarios[1].steps = contract().scenarios[0].steps;
  return {name: 'Counter', summary: 'A counter', requirements: ['Count.'], allowedPaths, milestones: [{title: 'First', instruction: 'Build it', contract: contract()}, {title: 'Final', instruction: 'Finish it', contract: contract()}], finalContract: contract(), ...(profile === 'game' ? {game} : {})};
}
const reason = run => { try { run(); return null; } catch (error) { return error.issues?.[0]?.message ?? error.message; } };
/** Why the first coding run that cannot start does not: the marker of every milestone is written as the dispatch writes it. */
const refusedStart = (spec, profile) => spec.milestones.map((_, milestone_index) => reason(() => projectMarker(projectMarkerContext(developmentBinding({id: '11111111-1111-4111-8111-111111111111', profile, spec, milestone_index,
  baseline_sha: 'a'.repeat(40), verified_sha: null}, null), {codingModel: 'gpt-5.3-codex', reviewModel: 'gpt-5.3-codex'})))).find(Boolean) ?? null;

const texts = ['', ' ', '\u00a0', '\ufeff', '\u2028', 'a\nb', 'a\tb', 'a\rb', 'a\u0000b', 'a\u007fb', ' body ', 'BODY', '*', '\u200b', 'a\u2028b', '"quoted" <b>é 王 😀', 'x'.repeat(200), 'x'.repeat(500), 'x'.repeat(2000), 'x'.repeat(2001)];
const paths = ['/', '/a?b=c', '/a//b', '/a?x=../b', '/a:b', '/é', '/a\nb', '/a\u0000b', '/a/../b', '/a%20b', '/a#b', '//a', 'a', '/' + 'x'.repeat(299), '/' + 'x'.repeat(300)];
const step = (action, key) => (scenario, text) => { for (const s of scenario.steps) if (s.action === action) s[key] = text; };
const places = {'the selector of a click': [step('click', 'selector'), texts], 'the selector of a filled field': [step('fill', 'selector'), texts], 'a filled value': [step('fill', 'value'), texts], 'the selector of a visible element': [step('expectVisible', 'selector'), texts],
  'the selector of an expected text': [step('expectText', 'selector'), texts], 'an expected text': [step('expectText', 'value'), texts], 'the name of a scenario': [(scenario, text) => { scenario[Object.hasOwn(scenario, 'id') ? 'id' : 'name'] = text; }, texts],
  'the path of a step': [step('goto', 'path'), paths], 'the path of a contract': [(_scenario, text, contract) => { if (contract) contract.path = text; }, paths]};

test('no plan is approved whose browser contract a coding run refuses', () => {
  const seen = {readable: 0, before: 0, now: 0};
  for (const profile of ['software', 'game']) for (const [place, [write, values]] of Object.entries(places)) for (const text of values) for (const only of ['the first milestone', 'the final one']) {
    const spec = plan(profile), contracts = only === 'the first milestone' ? [spec.milestones[0].contract] : [spec.milestones[1].contract, spec.finalContract];
    for (const c of contracts) write(c.scenarios[0], text, c);
    if (only === 'the final one' && spec.game) write(spec.game.acceptance.scenarios[1], text);
    const refused = refusedStart(spec, profile), returned = reason(() => validateProjectPlan(structuredClone(spec))), what = `${place} of ${only}, ${profile}: ${JSON.stringify(text.slice(0, 20))} (${refused} | ${returned})`;
    if (refused) assert.ok(returned, what);
    if (!returned) seen.readable++; else if (!returned.startsWith('No coding run can read ')) seen.before++; else {
      seen.now++;
      assert.equal(refused, /: ([^:]+)\. Every path, name, selector, filled value and expected text is one line without control characters and has a visible character; only an expected text may be empty\.$/.exec(returned)?.[1], what);
      const contract = contracts[0], scenario = place === 'the path of a contract' ? '' : `scenario ${JSON.stringify(contract.scenarios[0].name)} of `;
      assert.ok(returned.startsWith(`No coding run can read ${scenario}the browser contract ${contract.path}: `), what);
    }
  }
  assert.ok(seen.readable > 200 && seen.before > 50 && seen.now > 200, JSON.stringify(seen));
});
test('the scenario that a coding run refuses is named, not the one before it', () => {
  const spec = plan('software'), good = structuredClone(contract().scenarios[0]);
  for (const c of [spec.milestones[1].contract, spec.finalContract]) { c.scenarios.unshift({...good, name: 'first'}); c.scenarios[1].steps[2].selector = 'a\nb'; }
  assert.throws(() => validateProjectPlan(spec), /^Error: No coding run can read scenario "browser" of the browser contract \/counter: /);
});
test('a readable plan is returned as it was, and the older rules keep their own words', () => {
  for (const profile of ['software', 'game']) assert.deepEqual(validateProjectPlan(plan(profile)), plan(profile));
  const silent = plan('software'), whole = plan('software');
  for (const c of [silent.milestones[1].contract, silent.finalContract]) c.scenarios[0].steps.splice(3);
  for (const c of [whole.milestones[1].contract, whole.finalContract]) c.scenarios[0].steps[3].selector = 'body';
  for (const spec of [silent, whole]) assert.throws(() => validateProjectPlan(spec), /^Error: Scenarios require actual application assertions\. .* Refused: "browser"$/);
});
test('a refused plan names every path and every scenario that has to change, with the rule of each', () => {
  const PATHS = 'Scope requires isolated application/source/test paths; dependencies, secrets and deployment configuration need a separate decision. Each entry of allowedPaths names, once, a file with its extension or a directory with a closing slash below app/, apps/, components/, lib/, public/, tests/ or docs/, never one of these directories itself, in letters, digits and _ . - [ ] only, with no .env, .git, .github, node_modules, package.json, lock file, .npmrc, vercel.json or next.config in it. Refused: ';
  const SCENARIOS = 'Scenarios require actual application assertions. Every scenario has an expectVisible or expectText step, and the selector of such a step names an element of the application, never html, body, :root or *. Refused: ';
  const returned = spec => { try { validateProjectPlan(spec); return null; } catch (error) { return error.message; } };
  const spec = plan('software'), good = structuredClone(contract().scenarios[0]), last = good.steps.length - 1;
  const at = (name, selector) => { const s = {...structuredClone(good), name}; s.steps[last] = {action: 'expectText', selector, value: 'Ready'}; return s; };
  const silent = {...structuredClone(good), name: 'says nothing', steps: good.steps.filter(s => !s.action.startsWith('expect'))};
  // What the writer of a real project returned three times: the whole page as the place of a text, and a top directory as the scope.
  const scenarios = [at('the page', 'body'), good, at('the root', ':root'), silent, at('everything', '*')];
  for (const c of [spec.milestones[1].contract, spec.finalContract]) c.scenarios = structuredClone(scenarios);
  spec.allowedPaths = [...spec.allowedPaths, 'tests/', 'package.json', 'lib/../secrets/', '.github/workflows/ci.yml'];
  assert.equal(returned(spec), PATHS + '"tests/"; "package.json"; "lib/../secrets/"; ".github/workflows/ci.yml"\n' + SCENARIOS + '"the page"; "the root"; "says nothing"; "everything"', 'each one once, though two contracts hold it');
  // What no package can hold, no coding run may change or no release may publish stops the project long after the approval.
  const held = structuredClone(plan('software')); held.allowedPaths = ['app/demo/', 'lib/demo/rules.ts', 'app/demo/[game]/', 'app/demo/', 'app/other', 'lib/demo//', 'app/[...any]', 'apps/demo/package.json', 'app/demo/next.config.mjs', 'lib/demo/.git/', 'public/demo.svg'];
  assert.equal(returned(held), PATHS + '"app/demo/"; "app/other"; "lib/demo//"; "app/[...any]"; "apps/demo/package.json"; "app/demo/next.config.mjs"; "lib/demo/.git/"');
  const paths = structuredClone(spec); for (const c of [paths.milestones[1].contract, paths.finalContract]) c.scenarios = [structuredClone(good)];
  assert.equal(returned(paths), PATHS + '"tests/"; "package.json"; "lib/../secrets/"; ".github/workflows/ci.yml"');
  paths.allowedPaths = plan('software').allowedPaths; assert.equal(returned(paths), null);
  // A milestone that is not the last one has a contract of its own, and a path may lie at the right place with a wrong name.
  const early = plan('software'); early.milestones[0].contract.scenarios.push(at('Move; then reload', 'HTML')); early.allowedPaths = [...early.allowedPaths, 'app/(games)/board/page.tsx', 'app/board/ ', 'docs/.env.example'];
  assert.equal(returned(early), PATHS + '"app/(games)/board/page.tsx"; "app/board/ "; "docs/.env.example"\n' + SCENARIOS + '"Move; then reload"', 'a name is quoted, so that its end can be seen');
  // The writer reads at most 2,000 characters of a refusal. Both rules and the first names of each are always among them, and what is missing is counted.
  const long = structuredClone(spec); long.allowedPaths = Array.from({length: 12}, (_, i) => 'tests/' + i + '\u{1F3B2}'.repeat(90));
  for (const c of [long.milestones[1].contract, long.finalContract]) c.scenarios = Array.from({length: 20}, (_, i) => at(i + '\u{1F3B2}'.repeat(90), 'body'));
  const shown = returned(long), [scope, silence] = shown.split('\n'), name = i => `"${i}${'\u{1F3B2}'.repeat((100 - String(i).length) / 2 | 0)}…"`;
  assert.ok(shown.length <= 2000 && shown.length > 1800, String(shown.length)); assert.doesNotMatch(shown, /[\ud800-\udbff](?![\udc00-\udfff])/);
  const listed = [scope.slice(PATHS.length), silence.slice(SCENARIOS.length)].map(text => text.split('; '));
  assert.ok(scope.startsWith(PATHS) && silence.startsWith(SCENARIOS));
  assert.deepEqual(listed.map(names => names.at(-1)), [`and ${12 - listed[0].length + 1} more`, `and ${20 - listed[1].length + 1} more`]);
  assert.deepEqual(listed.map(names => names.slice(0, -1)), [listed[0].slice(0, -1).map((_, i) => name('tests/' + i)), listed[1].slice(0, -1).map((_, i) => name(i))]);
  // A short list leaves its room to the other one, and names that only control characters make long are cut as they are shown.
  const few = structuredClone(long); few.allowedPaths = [...plan('software').allowedPaths, 'tests/'];
  assert.ok(returned(few).split('\n')[1].split('; ').length > listed[1].length && returned(few).startsWith(PATHS + '"tests/"\n'));
  for (const c of [few.milestones[1].contract, few.finalContract]) c.scenarios = [at('\u0001'.repeat(200), 'body')];
  assert.equal(returned(few), PATHS + '"tests/"\n' + SCENARIOS + `"${'\\u0001'.repeat(16)}…"`);
});

// ---------------------------------------------------------------------------
// The size of a plan, and the characters that no database stores
// ---------------------------------------------------------------------------
const size = spec => canonical(specificationView(spec)).length;
/** A plan of exactly this size. The text of a game grows in a state of its engine, any other plan in its first milestone. */
function sized(profile, characters) {
  const spec = plan(profile), [first] = spec.milestones;
  if (profile === 'game') { spec.game.acceptance.scenarios[0].steps[0].expectedState.note = ''; spec.game.acceptance.scenarios[0].steps[0].expectedState.note = 'x'.repeat(characters - size(spec)); return spec; }
  const {steps} = first.contract.scenarios[0];
  while (characters - size(spec) > 3000) steps.push({action: 'expectText', selector: '#line-' + steps.length, value: 'y'.repeat(1900)});
  first.instruction += 'x'.repeat(characters - size(spec));
  return spec;
}
test('a contract that equals finalContract is counted once, and the view gives every contract back', () => {
  const other = spec => { spec.milestones[0].contract.scenarios[0].steps.pop(); return spec; };
  for (const profile of ['software', 'game']) for (const spec of [plan(profile), other(plan(profile))]) {
    const same = canonical(spec.milestones[0].contract) === canonical(spec.finalContract), before = structuredClone(spec), view = specificationView(spec);
    const {contract: _first, ...first} = spec.milestones[0], {contract: _last, ...last} = spec.milestones[1];
    assert.deepEqual(view.milestones, [same ? {...first, contractRef: 'finalContract'} : spec.milestones[0], {...last, contractRef: 'finalContract'}]);
    const {milestones: _milestones, game: _game, ...rest} = spec, {milestones, game, ...shown} = view;
    assert.deepEqual([shown, spec], [rest, before]);
    assert.deepEqual(milestones.map(({contractRef, ...milestone}) => contractRef ? {...milestone, contract: view[contractRef]} : milestone), spec.milestones);
    assert.equal(Object.hasOwn(view, 'game'), profile === 'game');
    // The order in which a writer names the fields of a contract makes no other contract.
    const turned = structuredClone(spec); turned.finalContract = Object.fromEntries(Object.entries(turned.finalContract).reverse());
    assert.equal(size(turned), size(spec));
  }
});
test('a plan without a game is measured by what it says, and is refused above 20,000 characters with its number', () => {
  assert.deepEqual([SPECIFICATION_LIMIT, GAME_SPECIFICATION_LIMIT], [20000, 40000]);
  const full = sized('software', 20000);
  assert.equal(size(full), 20000);
  assert.deepEqual(validateProjectPlan(full), full);
  assert.throws(() => validateProjectPlan(sized('software', 20001)), /^Error: Specification needs 20,001 characters, maximum 20,000; a milestone contract that equals finalContract is counted once\. Preserve every requirement; state each one once, shorten the instructions and give a milestone contract only the steps that prove that milestone$/);
  // The complete text is longer, because the last milestone repeats finalContract.
  const repeated = plan('software'), steps = Array.from({length: 7}, (_, i) => ({action: 'expectText', selector: '#line-' + i, value: 'y'.repeat(1900)}));
  for (const contract of [repeated.milestones[1].contract, repeated.finalContract]) contract.scenarios[0].steps.push(...steps);
  assert.ok(size(repeated) < 20000 && canonical(repeated).length > 25000);
  assert.deepEqual(validateProjectPlan(repeated), repeated);
  // With the same steps in the first milestone as well, nothing is added. A first milestone that differs is counted.
  repeated.milestones[0].contract.scenarios[0].steps.push(...steps);
  assert.deepEqual(validateProjectPlan(repeated), repeated);
  repeated.milestones[0].contract.scenarios[0].steps.pop();
  assert.throws(() => validateProjectPlan(repeated), new RegExp(`^Error: Specification needs ${size(repeated).toLocaleString('en-US')} characters, maximum 20,000; `));
});
test('a game plan keeps its own limit, and the size of a plan is stated only when nothing else is wrong with it', () => {
  const full = sized('game', 40000);
  assert.equal(size(full), 40000);
  assert.deepEqual(validateProjectPlan(full), full);
  assert.throws(() => validateProjectPlan(sized('game', 40001)), /^Error: Specification exceeds the 40,000-character lossless game approval\/evidence package; /);
  for (const [change, words] of [[spec => { spec.allowedPaths = ['lib/.env']; }, /^Error: Scope requires isolated application/], [spec => { spec.milestones[1].contract.scenarios[0].steps.pop(); }, /^Error: Final milestone must execute the entire final acceptance contract$/],
    [spec => { spec.milestones[0].contract.scenarios[0].steps[2].selector = 'a\nb'; }, /^Error: No coding run can read /], [spec => { spec.summary += '\0'; }, /^Error: Specification contains a null character /]]) {
    const large = sized('software', 21000); change(large); assert.throws(() => validateProjectPlan(large), words);
  }
});

/** Every text of a plan, with a function that replaces it. Only the parts of a game have keys that a writer chooses. */
function textsOf(value, set, at = '') {
  if (typeof value === 'string') return [{at, text: value, set}];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => [
    ...(at.startsWith('game') && !Array.isArray(value) ? [{at: `${at}.${key} (key)`, text: key, set: text => { delete value[key]; value[text] = item; }}] : []),
    ...textsOf(item, text => { value[key] = text; }, at ? `${at}.${key}` : key)]);
}
test('a character that no database stores is refused wherever it stands in a plan', () => {
  const refused = /^Specification contains a null character or half of a surrogate pair \(a broken emoji\), which no database can store; remove it$/;
  for (const profile of ['software', 'game']) {
    const count = textsOf(plan(profile), null).length, seen = new Set();
    for (let index = 0; index < count; index++) for (const [name, character] of [['null', '\0'], ['a first half', '\ud83d'], ['a second half', '\ude00'], ['two halves in the wrong order', '\ude00\ud83d'], ['a half before a whole one', '\ud83d😀']]) for (const place of ['start', 'end']) {
      const spec = plan(profile), {at, text, set} = textsOf(spec, null)[index];
      // The name of an action is one of five words, and a path starts with a slash. The schema refuses everything else there.
      if (at.endsWith('.action') && !at.startsWith('game') || at.endsWith('path') && place === 'start' && !at.startsWith('game')) continue;
      set(place === 'end' ? text + character : character + text);
      assert.match(reason(() => validateProjectPlan(spec)) ?? 'accepted', refused, `${profile}, ${at}: ${name}`);
      seen.add(at.replace(/\.\d+(?=\.|$)/g, '[]'));
    }
    for (const at of ['name', 'summary', 'requirements[]', 'allowedPaths[]', 'milestones[].title', 'milestones[].instruction', 'milestones[].contract.path', 'milestones[].contract.scenarios[].name', 'milestones[].contract.scenarios[].steps[].selector', 'milestones[].contract.scenarios[].steps[].value', 'milestones[].contract.scenarios[].steps[].path', 'finalContract.scenarios[].steps[].value',
      ...(profile === 'game' ? ['game.enginePath', 'game.rules.rules[].id', 'game.acceptance.scenarios[].steps[].expectedState.count (key)', 'game.acceptance.scenarios[].steps[].action (key)'] : [])]) assert.ok(seen.has(at), `${profile}, ${at} was not tried: ${[...seen]}`);
  }
  // Complete characters of every length are texts like any other.
  for (const profile of ['software', 'game']) {
    const spec = plan(profile); spec.summary = 'é 王 😀 \ud83d\ude00 👩‍👩‍👧'; spec.requirements = ['♟ 𝒜.']; spec.milestones[0].instruction = '\u0001\u007f\ufffd\ud7ff\ue000';
    if (spec.game) spec.game.acceptance.scenarios[0].steps[0].expectedState['😀'] = '𝒜';
    assert.deepEqual(validateProjectPlan(spec), spec);
  }
});
