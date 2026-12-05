import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Execute the production statements with deferred I/O. A premature await, a
// lost checkpoint key, or a changed failure boundary affects these tests.
const source = readFileSync('app/api/chat/route.ts', 'utf8');
const range = (first, last) => {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start > 0 && end > start);
  return source.slice(start, end);
};
const preparation = range('    const contextPreparationStartedAt =', '    const imageFollowup =');
const progress = range('    const cachedTaskProgress =', '    // Resolve task identity');
const keys = ['attachment-history', 'attachment-catalog', 'task-progress', 'actor-projects'];
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture({cache = new Map(), managed, benchmarkRelay = false, restorationError} = {}) {
  const events = [], logs = [], loads = Object.fromEntries(keys.map(key => [key, deferred()]));
  const values = {
    'attachment-history': [{id: 'source-turn'}],
    'attachment-catalog': [{id: 'source-file', actorId: 'actor', chatId: 'chat'}],
    'task-progress': {projectContext: {userMessageId: 'source-turn'}},
    'actor-projects': [{projectContext: {userMessageId: 'other-verified-turn'}}],
  };
  let clock = 0;
  const load = key => { events.push(`load:${key}`); return loads[key].promise; };
  const environment = {
    actorId: 'actor', chatId: 'chat', verifiedWorkflow: {workflow: {request_id: 'request'}},
    currentAgentTask: () => managed, benchmarkRelay,
    performance: {now: () => ++clock}, console: {info: (label, value) => logs.push({label, ...value})},
    cachedWorkflowValue: async (key, reader) => {
      events.push(`checkpoint:${key}`);
      if (cache.has(key)) return cache.get(key);
      const value = await reader(); cache.set(key, value); return value;
    },
    getRecentMessages: (chatId, limit) => { assert.equal(chatId, 'chat'); assert.equal(limit, 60); return load(keys[0]); },
    loadActorAttachmentCatalog: actorId => { assert.equal(actorId, 'actor'); return load(keys[1]); },
    loadTaskProgress: (actorId, chatId) => { assert.equal(actorId, 'actor'); assert.equal(chatId, 'chat'); return load(keys[2]); },
    loadActorTaskProjects: actorId => { assert.equal(actorId, 'actor'); return load(keys[3]); },
    verifyTaskProgressForUse: async (actorId, chatId, value) => {
      assert.equal(actorId, 'actor'); assert.equal(chatId, 'chat');
      events.push('verify'); return {verified: value};
    },
    syncTaskProgress: (state, history) => { events.push('sync'); return {state, history}; },
    mergeTaskProjects: (state, projects) => { events.push('merge'); return {...state, projects}; },
    isolateCompanionProgress: value => value,
    restorationBoundary: () => { events.push('restore'); if (restorationError) throw restorationError; },
  };
  const js = ts.transpileModule(`const run = async () => {
    ${preparation}
    restorationBoundary();
    ${progress}
    return {attachmentHistory, catalog, priorTaskProgress};
  };`, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
  const run = new Function(...Object.keys(environment), `${js}\nreturn run;`)(...Object.values(environment));
  const finish = () => keys.forEach(key => loads[key].resolve(values[key]));
  return {run, finish, events, logs, loads, values, cache};
}

test('four original source reads start before any settles and preserve verification and source values', async () => {
  const f = fixture(), running = f.run();
  assert.deepEqual(f.events.filter(x => x.startsWith('load:')), keys.map(key => `load:${key}`));
  f.loads[keys[0]].resolve(f.values[keys[0]]);
  await flush();
  assert.equal(f.events.includes('restore'), false);
  f.finish();
  const result = await running;
  assert.equal(result.attachmentHistory, f.values[keys[0]]);
  assert.equal(result.catalog, f.values[keys[1]]);
  assert.equal(result.priorTaskProgress.state.verified, f.values[keys[2]]);
  assert.equal(result.priorTaskProgress.projects, f.values[keys[3]]);
  assert.deepEqual(f.events.slice(-4), ['restore', 'verify', 'sync', 'merge']);
  assert.deepEqual([...f.cache.keys()].sort(), [...keys].sort());
  assert.equal(f.logs.length, 5);
  assert.deepEqual(f.logs.filter(x => x.stage).map(x => x.stage).sort(), [...keys].sort());
  for (const log of f.logs) {
    assert.equal(log.requestId, 'request');
    assert.ok(Number.isFinite(log.elapsedMs) && log.elapsedMs >= 0);
    assert.ok(Object.keys(log).every(key => ['label', 'requestId', 'stage', 'elapsedMs', 'outcome', 'sourceCount'].includes(key)), 'timings contain no retrieved content');
  }
});

test('saved workflow checkpoints replay without reopening any source and remain verified at use', async () => {
  const values = new Map(keys.map(key => [key, key === 'task-progress' ? {saved: true} : []]));
  const f = fixture({cache: values}), result = await f.run();
  assert.deepEqual(f.events.filter(x => x.startsWith('load:')), []);
  assert.equal(result.priorTaskProgress.state.verified, values.get('task-progress'));
  assert.deepEqual(f.events.slice(-4), ['restore', 'verify', 'sync', 'merge']);
});

for (const [name, options, expectedLoads] of [
  ['benchmark', {benchmarkRelay: true}, [keys[0], keys[2], keys[3]]],
  ['managed attachments disabled', {managed: {snapshot: {attachments: false}}}, [keys[0], keys[2]]],
  ['managed attachments allowed', {managed: {snapshot: {attachments: true}}}, [keys[0], keys[1], keys[2]]],
]) test(`preserves ${name} catalog and project exclusions`, async () => {
  const f = fixture(options), running = f.run();
  assert.deepEqual(f.events.filter(x => x.startsWith('load:')), expectedLoads.map(key => `load:${key}`));
  f.finish(); await running;
  assert.deepEqual([...f.cache.keys()].sort(), [...expectedLoads].sort());
});

test('later read rejection is handled immediately; original history error wins before restoration', async () => {
  const f = fixture(), running = f.run();
  const outcome = running.then(() => null, error => error);
  const later = new Error('actor projects unavailable'), original = new Error('history unavailable');
  f.loads[keys[3]].reject(later);
  await flush(); // An unhandled rejection independently fails node:test.
  f.loads[keys[0]].reject(original);
  f.finish();
  assert.equal(await outcome, original);
  assert.equal(f.events.includes('restore'), false);
});

test('restoration failure retains precedence over a later task-progress read failure', async () => {
  const restorationError = new Error('source authorization failed');
  const f = fixture({restorationError}), running = f.run();
  const outcome = running.then(() => null, error => error);
  f.loads[keys[2]].reject(new Error('task checkpoint unavailable'));
  f.finish();
  assert.equal(await outcome, restorationError);
  assert.equal(f.events.includes('verify'), false);
});

test('task-progress checkpoint failure propagates before verification or project merge', async () => {
  const f = fixture(), running = f.run();
  const outcome = running.then(() => null, error => error);
  const error = new Error('task checkpoint unavailable');
  f.loads[keys[2]].reject(error); f.finish();
  assert.equal(await outcome, error);
  assert.equal(f.events.includes('restore'), true);
  assert.equal(f.events.includes('verify'), false);
});
