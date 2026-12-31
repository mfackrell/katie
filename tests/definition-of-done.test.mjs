// The definition of done: complete against the owner's words, proven only by using the live product, and decided by
// results that the implementation cannot write.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {LIMIT, validateLiveScenarios} from '../scripts/project-live-contract.mjs';
import {runLiveScenario} from '../scripts/project-live-scenarios.mjs';
import {contracts, intake, requests, ticTacToe} from './fixtures/definitions/projects.mjs';
import {modules} from './helpers/load-project-modules.mjs';

const {ownerStatements, validateDefinition, DEFINITION_RULE} = modules()('@/lib/projects/definition-of-done');
const click = {action: 'click', selector: '#go'}, reads = {action: 'expectText', selector: '#out', value: 'Saved'};
const live = (steps, more = {}) => ({name: 'use', signedIn: false, steps, ...more});

test('the owner request is split without losing or changing a word', () => {
  const text = 'Build a page. It keeps v1.2 data; nothing is lost!\nAsk me first? …';
  const parts = ownerStatements(text, 'Also in German.');
  assert.deepEqual(parts, ['Build a page.', 'It keeps v1.2 data;', 'nothing is lost!', 'Ask me first? …', 'Also in German.']);
  for (const [name, request] of Object.entries(requests)) assert.equal(ownerStatements(request).join(' '), request, name);
});

for (const [name, definition] of Object.entries({ticTacToe, intake})) test(`the definition of ${name} covers every statement of its original request`, () => {
  const statements = ownerStatements(requests[name]);
  assert.ok(validateDefinition(definition, statements, contracts[name]));
  for (const n of statements.keys()) {
    const without = {...definition, context: definition.context.filter(x => x !== n + 1),
      outcomes: definition.outcomes.map(o => ({...o, statements: o.statements.filter(x => x !== n + 1)})).filter(o => o.statements.length)};
    assert.throws(() => validateDefinition(without, statements, contracts[name]), new RegExp(`without an outcome: .*${n + 1} \\(|proves no outcome`), `statement ${n + 1} cannot be dropped`);
  }
});

test('an incomplete definition names everything that is missing', () => {
  const statements = ['One.', 'Two.'], base = {outcomes: [{statements: [1, 2], criteria: ['It saves.'], verify: [{live: 'use'}]}], context: [], live: [live([click, reads])]};
  assert.ok(validateDefinition(base, statements, []));
  assert.throws(() => validateDefinition({...base, outcomes: [{...base.outcomes[0], statements: [1, 3]}]}, statements, []), /without an outcome: 2 \("Two\."\).*no statements 3/s);
  assert.throws(() => validateDefinition({...base, context: [2]}, statements, []), /both outcome and context: 2/);
  assert.throws(() => validateDefinition({...base, outcomes: [{...base.outcomes[0], verify: [{live: 'other'}]}]}, statements, []), /unknown live check "other".*"use" proves no outcome/s);
  assert.throws(() => validateDefinition({...base, outcomes: [{...base.outcomes[0], verify: [{live: 'use'}, {contract: 'x'}]}]}, statements, []), /unknown finalContract scenario/);
  assert.throws(() => validateDefinition({...base, outcomes: [{...base.outcomes[0], verify: []}]}, statements, []));
  assert.throws(() => validateDefinition({...base, outcomes: [{...base.outcomes[0], verify: [{record: 'screenshot'}]}]}, statements, []));
});

test('superficial evidence is no live check', () => {
  const page = {action: 'goto', path: '/'};
  for (const [steps, reason] of [
    [[page, {action: 'expectVisible', selector: "[data-testid='done']"}], /proves nothing/], [[page, reads], /proves nothing/], [[page, click], /proves nothing/],
    [[page, reads, click], /proves nothing/], [[page, click, {action: 'expectVisible', selector: '#done'}], /proves nothing/], [[page, click, {...reads, value: ''}], /proves nothing/],
    [[click, {action: 'expectMatch', selector: '#out', pattern: '.*'}], /accepts any text/], [[click, {action: 'expectMatch', selector: 'body', pattern: 'Saved'}], /never the whole page/],
    [[{action: 'goto', path: 'https://elsewhere.example'}, click, reads], /inside the application/], [[{action: 'evaluate', script: '1'}], /unknown action/]])
    assert.throws(() => validateLiveScenarios([live(steps)]), reason, JSON.stringify(steps));
  assert.throws(() => validateLiveScenarios([live([click, reads], {cleanup: [{action: 'evaluate'}]})]), /unknown action/);
});

const PAGE = kind => `<!doctype html><button id="go">Go</button><p id="out"></p><p id="done">Done</p><select id="kind" onchange="document.querySelector('#chosen').textContent=this.value"><option value="a/one">First</option><option value="b/two">Second</option></select><p id="chosen"></p><script>
document.querySelector('#go').onclick=async()=>{const out=document.querySelector('#out');
${kind === 'real' ? "const r=await fetch('/api/items',{method:'POST',body:'{{token}}'});out.textContent=r.ok?'Saved':'Failed '+r.status;" : kind === 'label' ? "out.textContent='Saved';" : ''}};</script>`;
async function site(kind, work) {
  const items = [], cookies = [];
  const server = createServer((request, response) => {
    cookies.push([request.url, request.headers.cookie ?? '']);
    if (request.url === '/api/items' && request.method === 'POST') {
      const owner = /access=secret/.test(request.headers.cookie ?? '');
      if (owner) items.push('item'); response.statusCode = owner ? 201 : 401; return void setTimeout(() => response.end(owner ? '{"stored":"item","by":"server-1"}' : ''), 300);
    }
    if (request.url === '/api/items') return response.end(JSON.stringify(items));
    if (request.url === '/undo') { items.length = 0; response.setHeader('content-type', 'text/html'); return response.end('<button id="undo">Undone</button><p id="gone">Nothing is kept</p>'); }
    response.setHeader('content-type', 'text/html'); response.end(PAGE(kind));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const launchBrowser = async () => playwright.launch({executablePath: await chromium.executablePath(), args: chromium.args.filter(a => a !== '--single-process'), headless: true});
  const run = (scenario, options = {}) => runLiveScenario(scenario, origin, {deadline: Date.now() + 100_000, run: 'abc', deployed: false, launchBrowser, session: {access: 'secret'}, ...options});
  try { await work({run, items, cookies}); } finally { server.closeAllConnections(); await new Promise(done => server.close(done)); }
}
const saving = {name: 'saves', signedIn: true, steps: [{action: 'goto', path: '/'}, click, {...reads, within: 3}, {action: 'expectApi', path: '/api/items', pattern: 'item', count: 1, within: 2}]};
const answered = {action: 'expectResponse', path: '/api/items', pattern: '"by":"server-[0-9]"', count: 1, within: 2};

test('a live check passes only when the product really stores the result', {timeout: 120000}, async () => {
  await site('real', async ({run, items, cookies}) => {
    const good = await run(saving);
    assert.equal(good.passed, true, good.detail);
    assert.equal(items.length, 1);
    const origin = await run({...saving, steps: [...saving.steps.slice(0, 3), answered]});
    assert.equal(origin.passed, true, origin.detail);
    assert.match(JSON.stringify(origin.observed), /server-1/, 'the origin of the result is kept as evidence');
    const never = await run({...saving, steps: [...saving.steps.slice(0, 2), {...answered, count: 0, within: 1}]});
    assert.equal(never.passed, false, 'an answer that is still on its way is not proof that there is none');
    const asked = await run({...saving, steps: [...saving.steps.slice(0, 3), {...answered, path: '/api/items?id=1', within: 1}]});
    assert.equal(asked.passed, false, 'a check of one query does not accept the answer to another');
    assert.equal(JSON.stringify(good).includes('secret'), false, 'the record never holds the session');
    assert.ok(cookies.some(([, c]) => c.includes('access=secret')));
    cookies.length = 0;
    const guest = await run({...saving, signedIn: false});
    assert.equal(guest.passed, false);
    assert.match(guest.detail, /Failed 401/, 'what was seen instead is stated');
    assert.equal(cookies.some(([, c]) => c.includes('secret')), false, 'a signed-out check carries no session');
    await assert.rejects(run(saving, {session: undefined}), /needs a session/);
  });
  await site('label', async ({run}) => {
    const fake = await run(saving);
    assert.equal(fake.status, 'complete');
    assert.equal(fake.passed, false, 'a text that only claims the result does not pass');
    assert.match(fake.detail, /expectApi/);
    const origin = await run({...saving, steps: [...saving.steps.slice(0, 3), answered]});
    assert.equal(origin.passed, false);
    assert.match(origin.detail, /0 answer\(s\)/, 'the page never asked the server');
  });
});

test('a check chooses an option of a dropdown as a person would, by value or text', {timeout: 120000}, async () => {
  await site('real', async ({run}) => {
    const choose = value => run({name: 'choose', signedIn: false, steps: [{action: 'goto', path: '/'}, {action: 'fill', selector: '#kind', value, within: 2}, {action: 'expectText', selector: '#chosen', value: 'b/two', within: 2}]});
    for (const value of ['b/two', 'Second']) { const result = await choose(value); assert.equal(result.passed, true, result.detail); }
    assert.equal((await choose('missing')).passed, false, 'an option that is not offered cannot be chosen');
  });
});

test('what a check created is undone after a failure too, and a failed undo fails the check', {timeout: 120000}, async () => {
  const undo = [{action: 'goto', path: '/undo'}, {action: 'expectText', selector: '#gone', value: 'Nothing is kept', within: 2}];
  await site('real', async ({run, items}) => {
    const failed = await run({...saving, steps: [...saving.steps, {...reads, value: 'Something else', within: 1}], cleanup: undo});
    assert.equal(failed.passed, false);
    assert.match(failed.detail, /Something else/, 'the first failure is the one reported');
    assert.equal(items.length, 0);
    const stuck = await run({...saving, cleanup: [{action: 'expectApi', path: '/api/items', pattern: 'item', count: 0, within: 1}]});
    assert.equal(stuck.passed, false);
    assert.equal(stuck.observed.some(o => o.action === 'cleanup'), true);
  });
});

const definition = {outcomes: [{statements: [1], criteria: ['x'], verify: [{live: 'saves'}, {live: 'open'}]}], context: [], live: [saving, {...saving, name: 'open', signedIn: false}]};
function checks({results = [], allowed = true, fail = false} = {}) {
  const rows = new Map(), runs = [], sessions = {made: 0, ended: 0};
  const {advanceLiveChecks} = modules({'@/lib/projects/preview': {productionAccess: async origin => ({origin, cookies: []})}, '@/lib/data/supabase/admin': {getSupabaseAdminClient() { throw Error('no database'); }}})('@/lib/projects/live-verification');
  const store = {read: async () => [...rows.values()], store: async (_binding, unit) => {
    const row = {reason: null, detail: null, result: null, ...unit, attempts: (rows.get(unit.unit)?.attempts ?? 0) + 1}; rows.set(unit.unit, row); return row; }};
  return {rows, runs, sessions, tick: (deadline = Date.now() + 1e6) => advanceLiveChecks({origin: 'https://x.example.com', headSha: 'a'.repeat(40)}, definition, 'd'.repeat(64), 'p',
    {store, deadline, session: async () => { if (!allowed) return null; sessions.made++; return {cookies: {access: 's'}, end: async () => { sessions.ended++; }}; },
      run: async (scenario, _origin, options) => { runs.push([scenario.name, options.run, Boolean(options.session), options.separate]); if (fail) throw Error('broken'); return results.shift() ?? {status: 'complete', passed: true, detail: 'ok', observed: []}; }})};
}
const no = {status: 'complete', passed: false, detail: 'no answer', observed: []}, broken = {status: 'inconclusive', reason: 'network', detail: 'net'};

test('live checks: decided results are kept, a failure counts only when it repeats, every session ends', async () => {
  const good = checks({results: [no]});
  const answer = await good.tick();
  assert.equal(answer.state, 'pending', 'a first failure is checked again');
  const again = await good.tick();
  assert.equal(again.state, 'complete');
  assert.deepEqual(again.result.live.map(l => l.passed), [true, true]);
  assert.deepEqual(good.runs.map(r => [r[0], r[2]]), [['saves', true], ['open', false], ['saves', true]]);
  assert.notEqual(good.runs[0][1], good.runs[2][1], 'each run has a text of its own');
  assert.deepEqual(good.sessions, {made: 2, ended: 2});
  await good.tick();
  assert.equal(good.runs.length, 3, 'proven results are not run again');

  const bad = checks({results: [no, undefined, no]});
  await bad.tick();
  assert.deepEqual((await bad.tick()).result.live.map(l => l.passed), [false, true]);
});

test('live checks: no permission, no time and a broken infrastructure decide nothing about the product', async () => {
  const waiting = checks({allowed: false});
  assert.deepEqual(await waiting.tick(), {state: 'needs_owner'});
  assert.equal(waiting.runs.length, 0);
  const late = checks();
  assert.equal((await late.tick(Date.now() + 1000)).state, 'pending');
  assert.equal(late.runs.length, 0);
  const down = checks({results: Array(20).fill(broken)});
  let last;
  for (let i = 0; i < 6; i++) last = await down.tick();
  assert.equal(last.state, 'unavailable');
  assert.equal(last.reason, 'network');
  const died = checks({results: [{...broken, reason: 'browser'}]});
  assert.equal((await died.tick()).state, 'pending');
  assert.equal(died.runs.length, 1, 'a dead browser ends the tick; the other checks keep their attempts');
  assert.equal((await died.tick()).state, 'complete');
  assert.deepEqual(died.runs.map(r => r[3]), [false, true, false], 'only the check whose browser died runs in separate processes');
  const crash = checks({fail: true});
  await assert.rejects(crash.tick(), /broken/);
  assert.deepEqual(crash.sessions, {made: 1, ended: 1}, 'the session ends whatever happens');
});

test('a plan written for an owner request is refused without its complete definition; an earlier plan stays valid', () => {
  const {requireDefinition, statementsOf} = modules()('@/lib/projects/contract');
  const statements = ownerStatements(requests.ticTacToe), plan = {finalContract: {scenarios: contracts.ticTacToe.map(name => ({name}))}};
  assert.throws(() => requireDefinition(plan, statements), /needs definitionOfDone/);
  assert.throws(() => requireDefinition({...plan, definitionOfDone: {...ticTacToe, context: []}}, statements), /without an outcome: 12/);
  assert.ok(requireDefinition({...plan, definitionOfDone: ticTacToe}, statements));
  assert.ok(requireDefinition(plan, statementsOf({})), 'a specification that began before there was a definition');
});

test('What a dead browser left on the server is cleared before the next one starts',async()=>{
 const {clearDeadBrowsers}=await import('../scripts/project-browser-engine.mjs');
 const {mkdtempSync,mkdirSync,writeFileSync,utimesSync,readdirSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const directory=mkdtempSync(join(tmpdir(),'dead-browsers-'));
 try{
  for(const name of['core.chromium.41','chromium','corelib.so'])writeFileSync(join(directory,name),'x');
  for(const name of['playwright_chromiumdev_profile-old','playwright-artifacts-old','playwright_chromiumdev_profile-now','fonts']){mkdirSync(join(directory,name));writeFileSync(join(directory,name,'f'),'x');}
  const before=new Date(Date.now()-20*60_000);
  for(const name of['playwright_chromiumdev_profile-old','playwright-artifacts-old','fonts','chromium'])utimesSync(join(directory,name),before,before);
  assert.deepEqual(clearDeadBrowsers(directory).sort(),['core.chromium.41','playwright-artifacts-old','playwright_chromiumdev_profile-old']);
  assert.deepEqual(readdirSync(directory).sort(),['chromium','corelib.so','fonts','playwright_chromiumdev_profile-now']);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('the writer of a plan is told the limits its live checks are measured against', () => {
 assert.ok(DEFINITION_RULE.includes(`clickAny(selectors: 1 to ${LIMIT.selectors},`));
 assert.ok(DEFINITION_RULE.includes(`max is 1 to ${LIMIT.repeat};`));
 assert.ok(DEFINITION_RULE.includes(`At most ${LIMIT.scenarios} live checks of 170 seconds and ${LIMIT.steps} written steps each`));
});
