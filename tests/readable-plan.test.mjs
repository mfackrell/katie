import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';
import {projectMarker} from '../scripts/project-context.mjs';

// A coding run reads the browser contract of its milestone with rules of its own. A plan that broke one of them was
// approved, and then no coding run could start. Now the writer of the plan gets it back.
const load = modules({'@/lib/projects/organization': {organizationProjectEvidence: async () => ({})}});
const {validateProjectPlan} = load('@/lib/projects/contract'), {developmentBinding, projectMarkerContext} = load('@/lib/projects/start-capacity');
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
  for (const spec of [silent, whole]) assert.throws(() => validateProjectPlan(spec), /^Error: Scenarios require actual application assertions$/);
});
