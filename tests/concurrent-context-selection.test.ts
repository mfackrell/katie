import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Exercise the actual route statements and assembly implementation. Deferred
// dependencies make ordering observable without network calls or timing guesses.
const route = ts.createSourceFile('route.ts', readFileSync('app/api/chat/route.ts', 'utf8'), ts.ScriptTarget.Latest, true);
function find(predicate: (node: ts.Node) => boolean): ts.Node {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (!found && predicate(node)) found = node;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(route);
  assert.ok(found, 'actual route statement must remain available to the behavioral harness');
  return found;
}
function declaration(name: string, initializerIncludes?: string): ts.VariableDeclaration {
  return find(node => ts.isVariableDeclaration(node) && node.name.getText(route) === name &&
    (!initializerIncludes || Boolean(node.initializer?.getText(route).includes(initializerIncludes)))) as ts.VariableDeclaration;
}
function statement(node: ts.Node): ts.Statement {
  while (!ts.isStatement(node)) { assert.ok(node.parent); node = node.parent; }
  return node;
}
function between(first: ts.Node, last: ts.Node): string {
  return route.text.slice(statement(first).getStart(route), statement(last).getEnd());
}
function evaluate<T>(code: string, environment: Record<string, unknown>): T {
  const js = ts.transpileModule(`const closure = ${code};`, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  }).outputText;
  return new Function(...Object.keys(environment), `${js}\nreturn closure;`)(...Object.values(environment)) as T;
}
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const quietConsole = {info() {}, warn() {}, error() {}, log() {}};
const prep = between(declaration('formatSelectionContext'), declaration('memoryRetrievalFinishedAt'));
const join = between(declaration('originalSelection'), declaration('routingDecision'));
const settleOnFailure = find(node => ts.isExpressionStatement(node) && node.getText(route) === 'await pendingSelectionSettlement;').getText(route);
const now = '2026-12-03T12:00:00Z';
function storedState(modular = false) {
  return {
    actor: {id: 'actor', name: 'Katie', purpose: 'Keep the owner persona.', reviewMode: 'always',
      ...(modular ? {operatingInstructionMode: 'modular', operatingInstructionModules: [{id: 'tone', title: 'Tone', content: 'Module persona.'}]} : {})},
    chat: {id: 'chat', actorId: 'actor', title: 'Current chat', createdAt: now, updatedAt: now},
    shortTermMemory: {},
    intermediateMemory: {summary: 'Existing conversation summary.', summarizedThroughCreatedAt: '2026-11-01T00:00:00Z'},
    longTermMemory: {version: 3, entries: [
      {key: 'preference', value: 'Preserve LLM judgment.', source: 'user'},
      {key: 'correction.older', value: 'Older correction.', lastConfirmedAt: '2026-11-01'},
      {key: 'correction.latest', value: 'Latest correction.', lastConfirmedAt: '2026-12-01'},
    ]},
    recentMessages: [
      {id: 'u1', chatId: 'chat', role: 'user', content: 'Retain the current objective.', createdAt: now},
      {id: 'a1', chatId: 'chat', role: 'assistant', content: 'The current draft.', model: 'attributed-model', createdAt: now},
    ],
  };
}
type State = ReturnType<typeof storedState>;
type Assembled = {name: string; persona: string; cacheablePersona: string; summary: string;
  history: State['recentMessages']; shortTermMemory: Record<string, unknown>; actorRoutingProfile: unknown; reviewMode: string};

// Whole-module execution retains the real assembly code while replacing only
// external reads and stable policy text with explicit fixture dependencies.
function assemblyFixture(state = storedState(), managed = false, truncated = false,
  referenceWait?: Promise<unknown[]>) {
  const calls: string[] = [];
  const dependencies: Record<string, unknown> = {
    '@/lib/chat/message-reactions': {
      recentReactionContext: async () => { calls.push('reactions'); return 'Attributable reaction context.'; },
      recentActorReactionEvents: async () => { calls.push('reaction-events'); return 'Verified reaction events.'; },
    },
    '@/lib/agents/task-handoff-knowledge': {loadTaskHandoffKnowledgeContext: async () => { calls.push('handoff'); return 'Scoped task handoff.'; }},
    '@/lib/agents/policy': {currentAgentTask: () => managed ? {snapshot: {instructions: 'Saved task instructions.', reviewMode: 'always'}} : undefined},
    '@/lib/chat/deliverable-standard': {getDeliverableStandardInstruction: () => 'Deliverable policy.', getUniversalDeliverableInstruction: () => 'Universal policy.'},
    '@/lib/chat/adaptive-response-composition': {getAdaptiveResponseCompositionInstruction: () => 'Adaptive policy.'},
    '@/lib/data/persistence-store': {
      getChatContextState: async () => { calls.push('state'); return structuredClone(state); },
      listActorMemoryDocuments: async () => { calls.push('references'); return referenceWait ?? [
        {id: 'doc', title: 'Original record', createdAt: now, content: 'Full retained reference text.'},
        {id: 'oversized', title: 'Over budget', createdAt: now, content: 'x'.repeat(100_001)},
      ]; },
      getPendingIntermediateContext: async () => { calls.push('pending'); return {messages: [
        {id: 'older', chatId: 'chat', role: 'user', content: 'Original source history.', createdAt: '2026-11-20T00:00:00Z'},
        state.recentMessages[0],
      ], truncated}; },
    },
    '@/lib/memory/memory-contract': {MEMORY_ARCHITECTURE_GUIDE: 'Memory policy.', SHORT_TERM_MESSAGE_LIMIT: 2},
    '@/lib/memory/short-term': {messagesFromShortTermMemory: () => null,
      filterConversationalMessages: (rows: State['recentMessages']) => rows.filter(row => ['user', 'assistant'].includes(row.role))},
    '@/lib/memory/history-dedup': {uniqueMessagesById: (rows: State['recentMessages']) => [...new Map(rows.map(row => [row.id, row])).values()]},
    '@/lib/router/actor-routing-profile': {createNeutralActorRoutingProfile: () => ({version: 'neutral-fixture'})},
  };
  const module = {exports: {} as Record<string, unknown>};
  const js = ts.transpileModule(readFileSync('lib/memory/assemble-context.ts', 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  }).outputText;
  new Function('require', 'module', 'exports', 'console', js)((name: string) => {
    assert.ok(dependencies[name], `unexpected assembly dependency: ${name}`); return dependencies[name];
  }, module, module.exports, quietConsole);
  return {calls, api: module.exports as unknown as {
    assembleContext: (actorId: string, chatId: string, state?: State) => Promise<Assembled>;
    currentRoutingContext: (state: State, chatId: string) => Pick<Assembled, 'persona' | 'summary' | 'history' | 'actorRoutingProfile'>;
  }};
}

function routeFixture(options: {environment?: Record<string, unknown>; cache?: Map<string, unknown>; state?: State; prepOnly?: boolean} = {}) {
  const selection = deferred<unknown>();
  const retrieval = deferred<Assembled>();
  const selectionStarted = deferred<void>();
  const retrievalStarted = deferred<void>();
  const events: string[] = [];
  const selectedContexts: string[] = [];
  const assemblySnapshots: Array<State | undefined> = [];
  const answers: unknown[] = [];
  const cache = options.cache ?? new Map<string, unknown>();
  const state = options.state ?? storedState();
  const assembly = assemblyFixture(state);
  const full: Assembled = {name: 'Katie', persona: 'Full persona with retrieved reference records.', cacheablePersona: 'Stable persona.',
    summary: 'Full summary.', history: state.recentMessages, shortTermMemory: {}, actorRoutingProfile: {}, reviewMode: 'always'};
  const environment = {
    getAccountingScope: () => ({kind: 'standalone'}), standaloneRoutingDecisionContract: () => 'single-round-four-judge-v2',
    actorId: 'actor', chatId: 'chat', message: 'Current user request.', requestId: 'request',
    overrideProvider: undefined, overrideModel: undefined, explicitProviderRequest: null, hasVideoInput: false, attachments: [], images: [],
    requiresGoogleFileSource: () => false, imageFollowup: null, effectiveRepoId: null,
    explicitSavedProjectReference: false, priorTaskProgress: {pending: []}, selectionContext: () => 'none',
    providers: [{name: 'fixture-provider'}], routingMode: 'best_answer', routingTraceEnabled: false,
    memorySelectionMode: () => 'off', savedMemorySelection: () => null,
    performance, console: quietConsole,
    cachedWorkflowValue: async (key: string, load: () => Promise<unknown>) => {
      if (cache.has(key)) return cache.get(key);
      const value = await load(); cache.set(key, value); return value;
    },
    getChatContextState: async () => { events.push('snapshot'); return state; },
    currentRoutingContext: assembly.api.currentRoutingContext,
    deriveCurrentTurnFeedbackProvenance: async () => { events.push('feedback'); return null; },
    chooseProvider: async (_message: string, context: string) => {
      events.push('selection'); selectedContexts.push(context); selectionStarted.resolve(); return selection.promise;
    },
    assembleContext: async (_actor: string, _chat: string, snapshot?: State) => {
      events.push('retrieval'); assemblySnapshots.push(snapshot); retrievalStarted.resolve(); return retrieval.promise;
    },
    answer: (value: unknown) => { events.push('answer'); answers.push(value); },
    ...options.environment,
  };
  const run = evaluate<() => Promise<Record<string, unknown>>>(`async () => {
    let pendingSelectionSettlement;
    try {
      ${prep}
      ${options.prepOnly ? 'return {initialSelection, persona};' : `
        const routingContext = earlySelectionContext;
        const hasVisualInput = false, routingHints = [];
        const prepareCandidateRequest = () => { throw new Error('v2 must not perform old request preparation'); };
        const prepareGenerationContext = prepareCandidateRequest;
        ${join}
        answer({routingDecision, persona, summary, history: currentHistory, reviewMode});
        return {routingDecision, persona};
      `}
    } catch (error) { ${settleOnFailure} throw error; }
  }`, environment);
  return {run, selection, retrieval, selectionStarted, retrievalStarted, events, selectedContexts, assemblySnapshots, answers, cache, state, full};
}

for (const first of ['selection', 'retrieval'] as const) {
  test(`actual route overlaps both branches and waits for ${first === 'selection' ? 'retrieval' : 'selection'} before answering`, {timeout: 5_000}, async () => {
    const f = routeFixture();
    const task = f.run();
    await Promise.all([f.selectionStarted.promise, f.retrievalStarted.promise]);
    assert.deepEqual(f.events, ['snapshot', 'feedback', 'selection', 'retrieval']);
    assert.equal(f.assemblySnapshots[0], f.state, 'both branches share the same stored snapshot');
    assert.match(f.selectedContexts[0], /Existing conversation summary/);
    assert.match(f.selectedContexts[0], /attributed-model/);
    assert.doesNotMatch(f.selectedContexts[0], /Full persona with retrieved/);
    if (first === 'selection') f.selection.resolve({modelId: 'judge-selected-model'});
    else f.retrieval.resolve(f.full);
    await flush();
    assert.equal(f.answers.length, 0, 'neither branch alone may start the answering model');
    if (first === 'selection') f.retrieval.resolve(f.full);
    else f.selection.resolve({modelId: 'judge-selected-model'});
    const result = await task;
    assert.equal(f.selectedContexts.length, 1, 'the join reuses the original routing round');
    assert.equal(result.persona, f.full.persona);
    assert.deepEqual(f.answers, [{routingDecision: {modelId: 'judge-selected-model'}, persona: f.full.persona,
      summary: f.full.summary, history: f.full.history, reviewMode: 'always'}]);
  });
}

test('an early rejected judge round is handled immediately and never restarted after retrieval', {timeout: 5_000}, async () => {
  const f = routeFixture();
  const failure = new Error('No qualified judgment');
  const task = f.run();
  const outcome = task.then(() => null, error => error);
  await Promise.all([f.selectionStarted.promise, f.retrievalStarted.promise]);
  f.selection.reject(failure);
  await flush(); // An unhandled rejection here fails node:test independently.
  assert.equal(f.answers.length, 0);
  f.retrieval.resolve(f.full);
  assert.equal(await outcome, failure);
  assert.equal(f.selectedContexts.length, 1);
});

test('retrieval failure waits for already dispatched judges to settle before failing the workflow', {timeout: 5_000}, async () => {
  const f = routeFixture();
  const failure = new Error('Reference retrieval failed');
  let settled = false;
  const outcome = f.run().then(() => null, error => error).then(value => { settled = true; return value; });
  await Promise.all([f.selectionStarted.promise, f.retrievalStarted.promise]);
  f.retrieval.reject(failure);
  await flush();
  assert.equal(settled, false, 'paid attempts must settle before outer failure finalization');
  f.selection.resolve({modelId: 'judge-selected-model'});
  assert.equal(await outcome, failure);
  assert.equal(f.answers.length, 0);
  assert.equal(f.selectedContexts.length, 1);
});

test('resumption reuses the exact stored routing snapshot and assembled generation context', {timeout: 5_000}, async () => {
  const first = routeFixture();
  first.selection.resolve({modelId: 'selected'}); first.retrieval.resolve(first.full);
  await first.run();
  const changed = storedState(); changed.intermediateMemory.summary = 'Later database edit.';
  const resumed = routeFixture({cache: first.cache, state: changed});
  resumed.selection.resolve({modelId: 'selected'});
  await resumed.run();
  assert.deepEqual(resumed.selectedContexts, first.selectedContexts);
  assert.equal(resumed.events.includes('snapshot'), false);
  assert.equal(resumed.assemblySnapshots.length, 0, 'completed assembly is also checkpointed');
  assert.deepEqual(resumed.answers, first.answers);
  assert.equal(first.cache.get('routing-context-state:v2'), first.state);
});

for (const [label, environment] of [
  ['saved v1 workflow', {standaloneRoutingDecisionContract: () => 'consolidated-four-judge-v1'}],
  ['manual override', {overrideProvider: 'openai', overrideModel: 'chosen'}],
  ['native video', {hasVideoInput: true}],
  ['native file transport', {attachments: [{mimeType: 'application/pdf'}], requiresGoogleFileSource: () => true}],
  ['Developer Orchestrator', {getAccountingScope: () => ({kind: 'agent'})}],
] as const) {
  test(`${label} retains its existing preparation path`, async () => {
    const f = routeFixture({environment, prepOnly: true});
    f.retrieval.resolve(f.full);
    const result = await f.run();
    assert.equal(result.initialSelection, undefined);
    assert.equal(f.selectedContexts.length, 0);
    assert.deepEqual(f.assemblySnapshots, [undefined]);
    assert.equal(f.cache.has('routing-context-state:v2'), false);
  });
}

const repoPrefetch = between(declaration('earlyRepoGate'), declaration('prefetchedRepoFiles'));
const metadataConsumerStart = declaration('prefetched', 'prefetchedRepoMetadata');
const metadataConsumerEnd = find(node => ts.isExpressionStatement(node) && node.getText(route).startsWith('loadedRepoContext = prefetched?.ok'));
const metadataConsumer = between(metadataConsumerStart, metadataConsumerEnd);
const fileConsumer = between(declaration('prefetched', 'prefetchedRepoFiles'), declaration('settled', 'prefetched?.ok'));
const repoGateSource = ['CODE_PATCH_OR_DIFF_ROUTING_REGEX', 'REPO_SOURCE_EXPLICIT_MESSAGE_REGEX', 'REPO_SOURCE_INTENTS']
  .map(name => statement(declaration(name)).getText(route)).join('\n') + '\n' +
  find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'shouldAttachRepoSourceDeterministically').getText(route);

function repoFixture(overrides: Record<string, unknown> = {}) {
  const metadata = deferred<unknown>();
  const files = deferred<unknown>();
  const calls: Array<{name: string; args: unknown[]}> = [];
  const environment = {
    initialSelection: new Promise(() => {}), activeRepoContext: {id: 'repo', repositoryFullName: 'mfackrell/katie'},
    repoInjectionEnabled: true, ownSourceInspectionAuthorized: false, selfInspectionRequest: false,
    continuitySelfInspection: false, message: 'Review the routing source code.', performance,
    loadRepoGenerationContext: async (...args: unknown[]) => { calls.push({name: 'metadata', args}); return metadata.promise; },
    registerRepoBinding: (...args: unknown[]) => { calls.push({name: 'binding', args}); },
    selectFilesForInjection: async (...args: unknown[]) => { calls.push({name: 'select-files', args}); return {selected: ['app/api/chat/route.ts']}; },
    fetchFullFile: async (...args: unknown[]) => { calls.push({name: 'fetch-file', args}); return files.promise; },
    ...overrides,
  };
  const start = evaluate<() => {gate: {attach: boolean}; metadata?: Promise<unknown>; files?: Promise<unknown>;
    consumeMetadata: () => Promise<unknown>; consumeFiles: () => Promise<unknown>}>(`() => {
    ${repoGateSource}
    ${repoPrefetch}
    return {gate: earlyRepoGate, metadata: prefetchedRepoMetadata, files: prefetchedRepoFiles,
      consumeMetadata: async () => { let loadedRepoContext; ${metadataConsumer} return loadedRepoContext; },
      consumeFiles: async () => { ${fileConsumer} return {fileSelection, settled}; },
    };
  }`, environment);
  return {start, metadata, files, calls};
}

test('repository prefetch starts during judging and its exact metadata and files are reused', {timeout: 5_000}, async () => {
  const f = repoFixture();
  const running = f.start();
  assert.equal(running.gate.attach, true);
  assert.deepEqual(f.calls.map(call => call.name), ['metadata']);
  const metadata = {defaultBranch: 'reviewed-branch', metadataLine: 'Exact repository metadata.'};
  f.metadata.resolve(metadata);
  await flush();
  assert.deepEqual(f.calls.map(call => call.name), ['metadata', 'binding', 'select-files', 'fetch-file']);
  assert.deepEqual(f.calls.find(call => call.name === 'binding')?.args, ['repo', 'mfackrell/katie', 'reviewed-branch']);
  assert.deepEqual(f.calls.find(call => call.name === 'fetch-file')?.args, ['repo', 'app/api/chat/route.ts', 250_000]);
  const fullFile = {filePath: 'app/api/chat/route.ts', content: 'Original repository source.', isTruncated: false};
  f.files.resolve(fullFile);
  assert.equal(await running.consumeMetadata(), metadata);
  assert.deepEqual(await running.consumeFiles(), {fileSelection: {selected: ['app/api/chat/route.ts']},
    settled: [{status: 'fulfilled', value: fullFile}]});
  assert.equal(f.calls.filter(call => call.name === 'metadata').length, 1);
  assert.equal(f.calls.filter(call => call.name === 'select-files').length, 1);
  assert.equal(f.calls.filter(call => call.name === 'fetch-file').length, 1);
});

for (const [label, overrides] of [
  ['disabled owner setting', {repoInjectionEnabled: false}],
  ['unrelated conversation', {message: 'Morning.'}],
  ['no active repository', {activeRepoContext: null}],
  ['old preparation path', {initialSelection: undefined}],
  ['another repo with only Katie self-inspection permission', {repoInjectionEnabled: false, ownSourceInspectionAuthorized: true,
    activeRepoContext: {id: 'other', repositoryFullName: 'owner/other'}}],
] as const) {
  test(`repository prefetch preserves the existing gate for ${label}`, () => {
    const f = repoFixture(overrides); const running = f.start();
    assert.equal(running.metadata, undefined); assert.equal(running.files, undefined); assert.deepEqual(f.calls, []);
  });
}

test('explicit Katie self-inspection permission remains scoped to Katie source', async () => {
  const f = repoFixture({repoInjectionEnabled: false, ownSourceInspectionAuthorized: true, selfInspectionRequest: true, message: 'Inspect yourself.'});
  const running = f.start(); assert.equal(running.gate.attach, true);
  f.metadata.resolve(null);
  assert.deepEqual(await running.files, {ok: true, value: null});
  assert.deepEqual(f.calls.map(call => call.name), ['metadata']);
});

test('repository prefetch errors are settled and propagated without duplicated retrieval', async () => {
  const f = repoFixture(); const running = f.start();
  const failure = new Error('Repository access failed');
  f.metadata.reject(failure);
  await flush();
  await assert.rejects(running.consumeMetadata(), error => error === failure);
  await assert.rejects(running.consumeFiles(), error => error === failure);
  assert.deepEqual(f.calls.map(call => call.name), ['metadata']);
});

for (const modular of [false, true]) for (const managed of [false, true]) for (const truncated of [false, true]) {
  test(`snapshot reuse preserves full generation assembly: modular=${modular}, managed=${managed}, pendingTruncated=${truncated}`, async () => {
    const state = storedState(modular);
    const loaded = assemblyFixture(state, managed, truncated);
    const reused = assemblyFixture(state, managed, truncated);
    const normal = await loaded.api.assembleContext('actor', 'chat');
    const snapshot = await reused.api.assembleContext('actor', 'chat', state);
    assert.equal(JSON.stringify(snapshot), JSON.stringify(normal));
    assert.deepEqual(reused.calls, loaded.calls.filter(call => call !== 'state'));
    const instructions = modular
      ? ['Universal policy.', 'Adaptive policy.', 'Memory policy.', ...(managed ? [] : ['Keep the owner persona.']),
        'Module persona.', ...(managed ? ['Saved task instructions.'] : [])]
      : [managed ? 'Saved task instructions.' : 'Keep the owner persona.', 'Deliverable policy.', 'Adaptive policy.', 'Memory policy.'];
    assert.equal(snapshot.cacheablePersona, instructions.join('\n\n'));
    assert.ok(snapshot.persona.startsWith(`${snapshot.cacheablePersona}\n\n`));
    assert.match(snapshot.persona, /Attributable reaction context/);
    assert.match(snapshot.persona, /Verified reaction events/);
    assert.match(snapshot.persona, /Full retained reference text/);
    assert.doesNotMatch(snapshot.persona, /Over budget/);
    assert.ok(snapshot.persona.indexOf('CORRECTION correction.latest') < snapshot.persona.indexOf('CORRECTION correction.older'));
    assert.equal(snapshot.persona.includes('Scoped task handoff.'), managed);
    assert.deepEqual(snapshot.history.map(row => row.id), ['older', 'u1', 'a1']);
    assert.equal(snapshot.summary.includes('COVERAGE DEGRADED'), truncated);
    assert.equal(snapshot.reviewMode, 'always');
  });
}

test('lightweight current context is usable while full reference retrieval is still pending', {timeout: 5_000}, async () => {
  const references = deferred<unknown[]>();
  const state = storedState();
  const f = assemblyFixture(state, false, false, references.promise);
  const current = f.api.currentRoutingContext(state, 'chat');
  let complete = false;
  const full = f.api.assembleContext('actor', 'chat', state).then(value => { complete = true; return value; });
  await flush();
  assert.equal(complete, false);
  assert.equal(current.summary, state.intermediateMemory.summary);
  assert.deepEqual(current.history.map(row => row.id), ['u1', 'a1']);
  assert.match(current.persona, /Preserve LLM judgment/);
  references.resolve([{id: 'late', title: 'Retrieved record', createdAt: now, content: 'The late full reference.'}]);
  assert.match((await full).persona, /The late full reference/);
  assert.equal(f.calls.includes('state'), false);
});

test('cross-actor and cross-chat supplied snapshots are rejected before supporting context retrieval', async () => {
  const state = storedState(); const f = assemblyFixture(state);
  await assert.rejects(f.api.assembleContext('other-actor', 'chat', state), /does not belong/);
  await assert.rejects(f.api.assembleContext('actor', 'other-chat', state), /does not belong/);
  assert.throws(() => f.api.currentRoutingContext(state, 'other-chat'), /does not belong/);
  assert.throws(() => f.api.currentRoutingContext({...state, chat: {...state.chat, actorId: 'other'}}, 'chat'), /does not belong/);
  assert.deepEqual(f.calls, []);
});

test('memory selection starts from the routing snapshot while judges are still deciding, and never changes their context', async () => {
  const {indexLongTermMemory, startMemorySelection, savedMemorySelection} = await import('../lib/memory/select-long-term-memory');
  const chosen = deferred<unknown>(), started = deferred<Record<string, unknown>>();
  const measured = routeFixture({environment: {
    memorySelectionMode: () => 'on', currentAgentTask: () => undefined, indexLongTermMemory, startMemorySelection, savedMemorySelection,
    selectLongTermMemory: async (input: Record<string, unknown>) => { started.resolve(input); return chosen.promise; },
  }});
  const baseline = routeFixture();
  const running = measured.run(), ordinary = baseline.run();
  const input = await started.promise;
  await Promise.all([measured.selectionStarted.promise, measured.retrievalStarted.promise, baseline.selectionStarted.promise]);
  // The selector is running while neither the judges nor retrieval have finished.
  assert.equal(measured.answers.length, 0);
  assert.equal(input.message, 'Current user request.');
  assert.deepEqual((input.history as Array<{content: string}>).map(turn => turn.content), ['Retain the current objective.', 'The current draft.']);
  assert.deepEqual(measured.selectedContexts, baseline.selectedContexts);
  for (const fixture of [measured, baseline]) { fixture.selection.resolve({provider: 'p'}); fixture.retrieval.resolve(fixture.full); }
  // Routing and answering preparation complete even though selection never did.
  await Promise.all([running, ordinary]);
  assert.equal(measured.answers.length, 1);
});

async function memoryJoin(options: {mode?: string; intent?: string; outcome?: string; pending?: boolean; saveFails?: boolean} = {}) {
  const {indexLongTermMemory, formatSelectedMemory} = await import('../lib/memory/select-long-term-memory');
  const {SelectedMemoryContext} = await import('../lib/memory/memory-recall');
  const memoryInventory = indexLongTermMemory({version: 3, entries: [
    {key: 'preference.tone', value: 'Direct.', category: 'preference'}, {key: 'boat', value: 'Owns a boat.'}, {key: 'shed', value: 'Built a shed.'}]})!;
  const block = between(declaration('selectedMemory'), declaration('recallProvider'));
  const saved = new Map<string, unknown>();
  const decision = {version: 1, outcome: options.outcome ?? 'selected', reason: 'fixture', ids: ['M2'], selector: null, certainty: null, elapsedMs: 1};
  const never = new Promise<never>(() => {});
  const result = await evaluate<() => Promise<{personaForGeneration: string; selectedMemory: unknown; reviewPersona: string}>>(`async () => {
    let personaForGeneration = 'Before\\n' + memoryInventory.fullBlock + '\\nAfter';
    ${block}
    return {personaForGeneration, selectedMemory, reviewPersona: selectedMemory?.complete(personaForGeneration) ?? personaForGeneration};
  }`, {
    memoryInventory, formatSelectedMemory, SelectedMemoryContext, MEMORY_SELECTION_CHECKPOINT: 'memory-selection:v1',
    pendingMemorySelection: options.pending ? {result: never, settle: () => never} : {result: Promise.resolve(decision), settle: async () => decision},
    memorySelectionState: options.mode ?? 'on', resolvedRequestIntent: options.intent ?? 'general-text', selfInspectionRequest: false,
    requestId: 'request', performance, console: quietConsole,
    cachedWorkflowValue: async (key: string, load: () => Promise<unknown>) => {
      const value = await load(); if (options.saveFails) throw new Error('checkpoint unavailable'); saved.set(key, value); return value; },
  })();
  return {result, saved, reduced: !result.personaForGeneration.includes('Built a shed.')};
}

test('route uses the selected memories, keeps core memory and saves the decision for replay', async () => {
  const {result, saved, reduced} = await memoryJoin();
  assert.ok(reduced && result.selectedMemory && saved.has('memory-selection:v1'));
  assert.ok(result.personaForGeneration.includes('Owns a boat.') && result.personaForGeneration.includes('Direct.'));
  assert.ok(result.reviewPersona.includes('Built a shed.'), 'reviews check against everything saved');
  assert.ok(result.personaForGeneration.startsWith('Before\n') && result.personaForGeneration.endsWith('\nAfter'));
});

test('every required-review call checks against everything saved', () => {
  const review = find(node => ts.isPropertyAssignment(node) && node.name.getText(route) === 'prepareParams' &&
    node.getText(route).includes('routingAuthority: "explicit-preference"'));
  assert.match(review.getText(route), /replaceKatieRuntimeContext\(selectedMemory\?\.complete\(params\.persona\) \?\? params\.persona/);
});

test('route keeps full memory when the selector says so or its decision cannot be saved', async () => {
  for (const options of [{outcome: 'full'}, {saveFails: true}]) {
    const {result, reduced} = await memoryJoin(options);
    assert.equal(reduced, false); assert.equal(result.selectedMemory, null);
  }
});

test('shadow mode and image generation never wait for a selection and never save one', {timeout: 2_000}, async () => {
  for (const options of [{mode: 'shadow', pending: true}, {intent: 'image-generation', pending: true}]) {
    const {saved, reduced} = await memoryJoin(options);
    assert.equal(reduced, false); assert.equal(saved.size, 0);
  }
});

test('a saved selection stays in force across a mode change, and other saved requests keep full memory', async () => {
  const chosen = {version: 1, outcome: 'selected', reason: 'selected', ids: ['M2'], selector: 's', certainty: 'high', elapsedMs: 1};
  const source = `() => { ${between(declaration('savedMemoryDecision'), declaration('memorySelectionState'))} return memorySelectionState; }`;
  const state = (saved: unknown, mode: string) => evaluate<() => string>(source, {savedMemorySelection: () => saved, memorySelectionMode: () => mode})();
  for (const mode of ['on', 'shadow', 'off']) {
    assert.equal(state(chosen, mode), 'on', `saved selection, now ${mode}`);
    assert.equal(state({...chosen, outcome: 'full'}, mode), 'off', `saved full memory, now ${mode}`);
    assert.equal(state(null, mode), mode, `new request, ${mode}`);
  }
});
