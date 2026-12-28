import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const routeSource = readFileSync('app/api/chat/route.ts', 'utf8');
const routeAst = ts.createSourceFile('route.ts', routeSource, ts.ScriptTarget.Latest, true);
const quietConsole = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(name => [name, () => {}]));
const nativeRequire = createRequire(import.meta.url);
const plain = value => JSON.parse(JSON.stringify(value));
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function findNodes(predicate, root = routeAst) {
  const matches = [];
  const visit = node => {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return matches;
}

function unique(nodes, description) {
  assert.equal(nodes.length, 1, `Production route must have one ${description}`);
  return nodes[0];
}

function ancestor(node, predicate) {
  for (let current = node; current; current = current.parent) {
    if (predicate(current)) return current;
  }
  throw new Error('Expected route ancestor was not found');
}

const calls = name => findNodes(node => ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) && node.expression.text === name);
const call = name => unique(calls(name), `${name} call`);
const declaration = name => unique(findNodes(node => ts.isVariableDeclaration(node) &&
  ts.isIdentifier(node.name) && node.name.text === name), `${name} declaration`);
const statement = node => ancestor(node, current => current.parent && ts.isBlock(current.parent));
const code = node => node.getText(routeAst);
function blockBetween(first, last) {
  assert.equal(first.parent, last.parent, 'Route statements must share their production block');
  assert.ok(first.pos <= last.pos, 'Route statement order changed');
  return routeSource.slice(first.getStart(routeAst), last.end);
}

// Execute production statements selected by their AST, not copied gate logic.
const contextResolutionBlock = blockBetween(statement(declaration('contextClassification')), statement(declaration('pdfProgress')));
const continuitySelection = unique(findNodes(node => ts.isBinaryExpression(node) &&
  ts.isIdentifier(node.left) && node.left.text === 'taskProgress' &&
  ts.isIdentifier(node.right) && node.right.text === 'pdfProgress'), 'frozen task selection');
const selectionBlock = blockBetween(statement(continuitySelection), statement(declaration('requiredReviewForRequest')));
const documentSelection = code(statement(declaration('documentProduction')));
const collaborationGate = blockBetween(statement(declaration('websiteResearchRequired')), statement(declaration('collaborationEnabledForRequest')));
const generationParams = code(unique(findNodes(node => ts.isFunctionDeclaration(node) &&
  node.name?.text === 'buildGenerationParams'), 'buildGenerationParams function'));
const prepareCandidateRequest = code(statement(declaration('prepareCandidateRequest')));
const createParams = code(statement(declaration('createParams')));
const enqueueDelta = code(statement(declaration('enqueueDelta')));
const runAttempt = code(unique(findNodes(node => ts.isPropertyAssignment(node) &&
  node.name.getText(routeAst) === 'runAttempt' && ts.isArrowFunction(node.initializer)), 'generation attempt callback').initializer);
const reviewBlock = code(ancestor(call('runRequiredDraftReview'), ts.isIfStatement));
const escalationGuard = code(statement(declaration('escalatedConversation')));
const completionBlock = blockBetween(statement(call('applyAssistantToTaskProgress')),
  ancestor(call('resolvePendingReviewClarification'), ts.isIfStatement));
const projectRelayBlock = blockBetween(statement(declaration('explicitProjectControl')), statement(declaration('projectReply')));
const contentCall = unique(findNodes(node => ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) && node.expression.text === 'emitChunk' &&
  node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0]) &&
  node.arguments[0].properties.some(property => ts.isPropertyAssignment(property) &&
    property.name.getText(routeAst) === 'type' && ts.isStringLiteral(property.initializer) &&
    property.initializer.text === 'content') && node.pos > call('runRequiredDraftReview').pos), 'final content publication');

const ACTOR_ID = 'actor-fixture';
const CHAT_ID = 'chat-fixture';
const POSTING_ID = 'd915cf3e-9cd3-4199-a502-2d5ed8a5000d';
const QUESTION_ID = '44a6f320-6817-49f6-b040-83bbec75e1eb';
const REPLY_ID = 'ab735682-c041-4adc-aee0-188d66d01c83';
const OLD_REQUEST_ID = 'ca9c59aa-de01-46ec-88db-a77d6b0cc3b4';
const OLD_TASK = 'Please share 3 to 5 examples of your relevant experience.';
// The beginning of the actual pasted posting, sufficient to identify the project.
const DISTRIBUTION_POSTING = 'FP&A/P&L Advisor for PE-Backed Distribution Company (U.S. only; Hybrid)\n' +
  ' Southern California  11/02/2026 - 05/02/2027\n' +
  'Our client, an approximately $100M food distribution company, is seeking an FP&A/P&L Advisor to partner closely with a newly appointed President and support a broader performance improvement effort.';
const CURRENT_QUESTION = "**One question:** Do you have any distribution, wholesale, or sponsor-reporting experience that isn't in your record? If not, I'll position the application on the adjacent evidence above.";
const SHORT_REPLY = 'i do not have specific distribution, wholesale experience, i dont know what sporsor reporting is.';
const EXPLANATION = 'Sponsor reporting means financial updates prepared for a private-equity owner, such as monthly results and forecasts. Your lack of distribution or wholesale experience is clear; unfamiliarity with that term does not establish whether you have done the underlying work.';

function fixture() {
  const oldQuestion = 'Which four examples should I include in the earlier application?';
  const rows = [{
    request_id: OLD_REQUEST_ID, actor_id: ACTOR_ID, chat_id: CHAT_ID,
    assistant_message_id: 'old-question', created_at: '2026-10-13T19:53:26.164+00:00',
    updated_at: '2026-10-13T19:53:26.164+00:00',
    review_audit: { status: 'needs_user_input', pendingClarification: {
      question: oldQuestion, reason: 'An earlier task needed information.',
      deliverable: OLD_TASK, candidate: 'OLD FOUR-EXAMPLE DRAFT', requirementIds: ['examples'],
      sourceTurns: [{ id: 'latest-user', text: OLD_TASK }], createdAt: '2026-10-13T19:53:26.164+00:00',
    } },
  }];
  const requests = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://supabase.example.test');
    assert.equal(url.pathname, '/rest/v1/chat_requests');
    assert.equal(url.searchParams.get('actor_id'), `eq.${ACTOR_ID}`);
    assert.equal(url.searchParams.get('chat_id'), `eq.${CHAT_ID}`);
    const matches = rows.filter(row => [...url.searchParams].every(([field, value]) =>
      ['select', 'order', 'limit'].includes(field) || value === `eq.${String(row[field])}`));
    requests.push({ method: init.method, url });
    if (init.method === 'PATCH') {
      const patch = JSON.parse(String(init.body));
      for (const row of matches) Object.assign(row, patch);
      return new Response(null, { status: 204 });
    }
    assert.equal(init.method, 'GET');
    matches.sort((left, right) => right.created_at.localeCompare(left.created_at));
    if (init.headers?.Accept === 'application/vnd.pgrst.object+json') {
      return matches.length ? Response.json(matches[0]) : new Response(null, { status: 406 });
    }
    return Response.json(matches.slice(0, Number(url.searchParams.get('limit') ?? matches.length)));
  };
  const modules = new Map();
  const globals = { developerConversation:false, developerConversationNote:()=>null, isProjectResumeIntent:()=>false, boundDeveloperModification:false, savedBenchmarkProject:null, benchmarkIntake:false, benchmarkRelay:false,imageFollowup:null, selfToolsEnabled: false, selfInspectionRequest: false, AbortController, setTimeout, clearTimeout, performance, requestImages:[], isProjectStopIntent:text=>text === "Stop the coding project", startProjectIntent:()=>false, followupProjectIntent:()=>false, pastedConversationOffered:()=>false, URL, Response, Date, Map, Set, console: quietConsole, fetch,
    // These protocol fixtures exercise route decisions; durable accounting and
    // authenticated resume are covered by the standalone workflow tests.
    workflowTimestamp: () => '2026-10-28T00:00:00.000Z',
    workflowMessageId: () => undefined,
    currentStandaloneWorkflow: () => undefined,
    cachedWorkflowValue: async (_key, load) => load(),
    runWithOrchestratorAccounting: operation => operation(),
    getAccountingScope: () => undefined,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://supabase.example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only-no-network' } } };
  const load = path => {
    path = resolve(path.endsWith('.ts') ? path : path + '.ts');
    if (modules.has(path)) return modules.get(path);
    const exports = {};
    modules.set(path, exports);
    vm.runInNewContext(compile(readFileSync(path, 'utf8')), {
      ...globals, exports,
      require: name => name.startsWith('node:') || name === 'zod' ? nativeRequire(name)
        : load(name.startsWith('@/') ? name.slice(2) : resolve(dirname(path), name)),
    }, { filename: path });
    return exports;
  };
  const helpers = Object.assign({}, ...[
    'lib/providers/openai-cache', 'lib/chat/task-progress', 'lib/chat/task-progress-prompt', 'lib/chat/pdf-source-selection', 'lib/chat/response-policy', 'lib/chat/review-continuity',
    'lib/chat/review-sources', 'lib/chat/video-evidence', 'lib/collaboration/review-completion',
    'lib/collaboration/activation', 'lib/collaboration/review-mode', 'lib/data/supabase/admin', 'lib/agents/policy',
  ].map(load));
  Object.assign(helpers, load('lib/documents/intent'));
  const history = [
    { id: 'old-task', role: 'user', content: OLD_TASK },
    { id: 'old-question', role: 'assistant', content: oldQuestion },
  ];
  return { rows, requests, helpers, history, globals };
}

async function select(f, { message, messageId, priorTaskProgress, history, projectRelation = 'same_project', responsePurpose = 'conversation', reviewMode = 'always' }) {
  return vm.runInNewContext(compile(`(async () => {
    ${contextResolutionBlock}
    let taskProgress = pdfProgress;
    ${documentSelection}
    ${selectionBlock}
    ${collaborationGate}
    return { taskProgress, reviewTaskProgress, pendingReviewClarification, verifyingSavedDraft,
      savedDraftOriginalTask, taskProgressContext, resumptionContext, responsePolicy,
      requiredReviewForRequest, collaborationEnabledForRequest, documentProduction };
  })()`), {
    ...f.globals, ...f.helpers, actorId: ACTOR_ID, chatId: CHAT_ID, requestId: 'current-request',
    message, taskProgressUserMessageId: messageId, priorTaskProgress, history,
    attachmentHistory: history, newAttachments: [], freshVideoReferences: [], catalog:[],
    request: { headers: { get: () => 'current-request' } },
    currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    resolveProjectTransition: f.globals.resolveProjectTransition ?? (async () => undefined),
    projectRelationHint: projectRelation, responsePurposeHint: responsePurpose,
    explicitProjectControl: false, explicitSavedProjectReference: false,
    resolvedRequestIntent: 'general-text', resolvedRoutingIntentForReroute: { complexity: 'low' },
    reviewMode, attachments: [], images: [], storedWebsite: { fresh: false },
    timelineActive: false, mediaMemory: null, overrideProvider: null, overrideModel: null, hasVideoInput: false,
  });
}

async function replayPosting(f) {
  const before = f.helpers.rebuildTaskProgress(f.history);
  const posting = await select(f, { message: DISTRIBUTION_POSTING, messageId: POSTING_ID,
    priorTaskProgress: before, history: f.history, projectRelation: 'new_project', responsePurpose: 'deliverable' });
  assert.equal(posting.pendingReviewClarification, null);
  assert.equal(posting.resumptionContext, '');
  assert.equal(posting.taskProgress.projectContext.userMessageId, POSTING_ID);
  assert.equal(posting.taskProgress.objective.userMessageId, POSTING_ID);
  const progress = f.helpers.applyAssistantToTaskProgress(posting.taskProgress, { messageId: QUESTION_ID, text: CURRENT_QUESTION });
  const history = [...f.history, { id: POSTING_ID, role: 'user', content: DISTRIBUTION_POSTING },
    { id: QUESTION_ID, role: 'assistant', content: CURRENT_QUESTION }];
  return { progress, history };
}

function addCurrentPending(f, progress, questionMessageId, question, candidate = 'CURRENT SAVED DRAFT') {
  const pending = f.helpers.bindPendingReviewClarification({
    question, reason: 'Current task needs information.', deliverable: DISTRIBUTION_POSTING,
    candidate, requirementIds: ['experience'],
    sourceTurns: [{ id: 'latest-user', text: DISTRIBUTION_POSTING }],
    createdAt: '2026-10-16T19:31:41.000+00:00',
  }, progress, questionMessageId);
  const row = { request_id: 'current-pending', actor_id: ACTOR_ID, chat_id: CHAT_ID,
    assistant_message_id: questionMessageId, created_at: '2026-10-16T19:31:41.000+00:00',
    updated_at: '2026-10-16T19:31:41.000+00:00', review_audit: { status: 'needs_user_input', pendingClarification: pending } };
  f.rows.push(row);
  return row;
}

async function runPipeline(f, selection, { message = SHORT_REPLY, history, output = EXPLANATION, resultExtras = {}, generationMessage = message, reviewMode = 'always' }) {
  const counts = { provider: 0, collaboration: 0, capability: 0, review: 0 };
  const chunks = [];
  const generationInputs = [];
  const reviews = [];
  const providerResult = () => ({ text: output, provider: 'anthropic', model: 'fixture-haiku', ...resultExtras });
  const provider = { name: 'anthropic',
    async generate(params) { counts.provider++; generationInputs.push(params); return providerResult(); },
    async generateStream(params, hooks) {
      counts.provider++; generationInputs.push(params);
      await hooks.onTextDelta(output);
      return providerResult();
    },
  };
  const state = await vm.runInNewContext(compile(`(async () => {
    ${generationParams}
    const visualContinuity = null; // The fixture exercises non-image review routing.
    const imageGenerationRequested = false; // Mirror the real route's resolved image intent in this non-image route slice.
    const creativeTextNarrativeRequest = false; // Non-image review fixture has no fictional narrative; mirror the production intent gate.
    const generationContext = {responsePolicy, taskProgressContext, resumptionContext,
      creativeTextNarrativeRequest, visualContinuity};
    ${prepareCandidateRequest}
    ${createParams}
    ${enqueueDelta}
    const execute = ${runAttempt};
    let result = await execute({ provider, modelId }, 0);
    ${escalationGuard}
    ${reviewBlock}
    ${code(statement(declaration('imageAssets')))}
    const assistantText = result.text || streamedText;
    const assistantPresentation = null;
    const assistantMessageId = taskProgressAssistantMessageId;
    ${code(statement(contentCall))}
    ${completionBlock}
    return { result, taskProgress, escalatedConversation, reviewCompleted };
  })()`), {
    ...f.globals, ...f.helpers, ...selection,
    message, messageForGeneration: generationMessage, selectedDocumentSource: null, actorId: ACTOR_ID, chatId: CHAT_ID, requestId: 'current-request',
    taskProgressAssistantMessageId: 'current-answer', provider, providers: [provider], modelId: 'fixture-haiku',
    ownerCaptureTrace: undefined,
    cacheablePersona: 'Katie persona', selectedMemory: null, recallProvider: value => value, name: 'Katie', personaForGeneration: 'Katie persona', summary: '', historyForProvider: history,
    attachments: [], images: [], storedWebsite: { fresh: false, context: '', previousWebsiteEvidence: undefined },
    mediaMemory: null, timelineContext: '', hasVideoInput: false, creativeNarrativeRequest: false,
    resolvedRequestIntent: 'general-text', resolvedRoutingIntentForReroute: { complexity: 'low' },
    intentAuthority: 'llm', reviewMode, pendingVideoAssistantMessageId: null, reviewSourceParams: undefined,
    streamedText: '', reviewCompleted: false, reviewHasPendingClarification: false,
    collaborationResumeState: undefined, collaborationConfig: {}, collaborationDeadlineMs: Date.now() + 300_000,
    executionDeadlineMs: Date.now() + 600_000, selectionExplainer: null, savedWebsiteEvidence: undefined,
    buildKatieRuntimeContext: () => 'KATIE_RUNTIME_CONTEXT: fixture',
    replaceKatieRuntimeContext: (persona, runtime) => persona + '\n' + runtime,
    inferModelTier: () => 'light', shouldSuppressCalculationScaffolding: () => false,
    emitChunk: chunk => chunks.push(plain(chunk)), saveProviderSystemAudit: async () => {},
    saveTaskProgress: async () => true,
    runAdaptiveCollaboration: async () => {
      counts.collaboration++;
      return { result: providerResult(), streamedText: output, metadata: { used: true } };
    },
    runOnDemandCapabilityEscalation: async () => {
      counts.capability++;
      return { result: providerResult(), streamedText: output, metadata: null };
    },
    runRequiredDraftReview: async input => {
      counts.review++; reviews.push(input);
      return { result: { ...input.draft, text: 'REVIEWED: ' + input.draft.text }, audit: { status: 'approved' } };
    },
  });
  for (const params of generationInputs) {
    assert.equal(params.promptCacheKey, f.helpers.conversationCacheKey(ACTOR_ID, CHAT_ID),
      'Production generation must retain the actor/conversation cache scope');
  }
  return { counts, chunks, generationInputs, reviews, ...state };
}

test('actual route ordinary generation remains executable after retained-PDF export integration', async () => {
  assert.doesNotMatch(runAttempt, /retainedPdfExportAttachment/,
    'ordinary generation must not capture the retained-PDF binding');
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const selected = await select(f, { message: SHORT_REPLY, messageId: REPLY_ID, priorTaskProgress: progress, history });
  const result = await runPipeline(f, selected, { history });
  assert.equal(result.counts.provider, 1);
  assert.equal(result.chunks.find(chunk => chunk.type === 'content').text, EXPLANATION);
});

test('actual route rejects the old October pending task and answers the 97-character clarification directly', async () => {
  assert.equal(SHORT_REPLY.length, 97);
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const current = addCurrentPending(f, progress, QUESTION_ID, CURRENT_QUESTION);
  const selected = await select(f, { message: SHORT_REPLY, messageId: REPLY_ID, priorTaskProgress: progress, history });
  assert.equal(selected.pendingReviewClarification, null);
  assert.equal(selected.resumptionContext, '');
  assert.equal(selected.responsePolicy.purpose, 'conversation');
  assert.equal(selected.requiredReviewForRequest, false);
  assert.equal(selected.collaborationEnabledForRequest, false);
  assert.ok(selected.taskProgress.pending.some(question => question.assistantMessageId === QUESTION_ID));

  const result = await runPipeline(f, selected, { history });
  assert.deepEqual(result.counts, { provider: 1, collaboration: 0, capability: 0, review: 0 });
  assert.equal(result.generationInputs[0].user, SHORT_REPLY);
  assert.ok(!result.generationInputs[0].persona.includes('OLD FOUR-EXAMPLE DRAFT'));
  assert.ok(!result.generationInputs[0].persona.includes('KATIE_RESUME_PENDING_COMPLETION'));
  assert.ok(result.taskProgress.pending.some(question => question.assistantMessageId === QUESTION_ID));
  assert.ok(result.taskProgress.answered.some(answer => answer.userMessageId === REPLY_ID &&
    answer.partial === true && answer.answer === 'i do not have specific distribution, wholesale experience'));
  assert.equal(current.review_audit.pendingClarification.resolvedAt, undefined);
  assert.equal(f.rows[0].review_audit.pendingClarification.resolvedAt, undefined);
  assert.equal(f.requests.filter(request => request.method === 'PATCH').length, 0);
  assert.equal(result.chunks.find(chunk => chunk.type === 'content').text, EXPLANATION);
});

test('actual route reviews unexpected substantive output before publication and keeps the latest source literal', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const selected = await select(f, { message: SHORT_REPLY, messageId: REPLY_ID, priorTaskProgress: progress, history });
  const draft = 'Here is your revised application: I bring extensive financial transformation experience.';
  const result = await runPipeline(f, selected, { history, output: draft,
    generationMessage: SHORT_REPLY + '\n\nGENERATION-ONLY INTERNAL CONTEXT' });
  assert.equal(result.escalatedConversation, true);
  assert.deepEqual(result.counts, { provider: 1, collaboration: 0, capability: 0, review: 1 });
  assert.equal(result.chunks.filter(chunk => chunk.type === 'delta').length, 0);
  assert.equal(result.chunks.find(chunk => chunk.type === 'content').text, 'REVIEWED: ' + draft);
  const review = result.reviews[0];
  assert.deepEqual(plain(review.sourceTurns.at(-1)), { id: 'latest-user', text: SHORT_REPLY });
  assert.ok(review.sourceTurns.some(turn => turn.text === DISTRIBUTION_POSTING));
  assert.ok(review.sourceTurns.every(turn => !turn.text.includes('GENERATION-ONLY INTERNAL CONTEXT')));
  assert.equal(review.assessmentParams.user, SHORT_REPLY);
});

test('actual route retains mandatory review for a terse drafting request despite a conversation hint', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const message = 'Draft the application.';
  const selected = await select(f, { message, messageId: 'draft-request', priorTaskProgress: progress, history });
  assert.equal(selected.responsePolicy.purpose, 'deliverable');
  assert.equal(selected.requiredReviewForRequest, true);
  assert.equal(selected.collaborationEnabledForRequest, true);
  const result = await runPipeline(f, selected, { message, history, output: 'A short candidate response.' });
  assert.equal(result.counts.collaboration, 1);
  assert.equal(result.counts.review, 1);
  assert.equal(result.chunks.find(chunk => chunk.type === 'content').text, 'REVIEWED: A short candidate response.');
  assert.deepEqual(plain(result.reviews[0].sourceTurns.at(-1)), { id: 'latest-user', text: message });
});

test('actual output safeguard reviews reported helper work even when its final text is brief', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const selected = await select(f, { message: SHORT_REPLY, messageId: REPLY_ID, priorTaskProgress: progress, history });
  const result = await runPipeline(f, selected, { history, output: 'Done.',
    resultExtras: { collaboration: { used: true, delegationCount: 1 } } });
  assert.equal(result.escalatedConversation, true);
  assert.equal(result.counts.review, 1);
  assert.equal(result.chunks.find(chunk => chunk.type === 'content').text, 'REVIEWED: Done.');
});

test('actual saved-verification retry reviews the matched candidate without generating a replacement', async () => {
  const f = fixture();
  const replay = await replayPosting(f);
  const question = 'Would you like me to retry verification with the saved draft?';
  const progress = f.helpers.applyAssistantToTaskProgress(replay.progress, { messageId: 'retry-question', text: question });
  const history = [...replay.history, { id: 'retry-question', role: 'assistant', content: question }];
  const current = addCurrentPending(f, progress, 'retry-question', question, 'EXACT SAVED CANDIDATE');
  const selected = await select(f, { message: 'yes', messageId: 'retry-answer', priorTaskProgress: progress, history });
  assert.equal(selected.pendingReviewClarification?.requestId, current.request_id);
  assert.equal(selected.verifyingSavedDraft, true);
  assert.equal(selected.requiredReviewForRequest, true);
  assert.equal(selected.collaborationEnabledForRequest, false);
  const result = await runPipeline(f, selected, { message: 'yes', history });
  assert.deepEqual(result.counts, { provider: 0, collaboration: 0, capability: 0, review: 1 });
  assert.equal(result.reviews[0].draft.text, 'EXACT SAVED CANDIDATE');
  assert.deepEqual(plain(result.reviews[0].sourceTurns.at(-1)), { id: 'latest-user', text: 'yes' });
  assert.ok(!result.reviews[0].assessmentParams.user.includes('EXACT SAVED CANDIDATE'));
  assert.equal(current.review_audit.pendingClarification.resumedByRequestId, 'current-request');
  assert.equal(f.rows[0].review_audit.pendingClarification.resolvedAt, undefined);
});

test('PDF source preselection borrows only the bound active review task', async () => {
  const f = fixture();
  const replay = await replayPosting(f);
  const question = 'Would you like me to retry verification with the saved draft?';
  const progress = f.helpers.applyAssistantToTaskProgress(replay.progress, { messageId: 'pdf-retry-question', text: question });
  const history = [...replay.history, { id: 'pdf-retry-question', role: 'assistant', content: question }];
  const current = addCurrentPending(f, progress, 'pdf-retry-question', question);
  current.review_audit.pendingClarification.deliverable = 'Analyze report.pdf page 2';
  current.review_audit.pendingClarification.sourceTurns = [{ id: 'latest-user', text: 'Analyze report.pdf page 2' }];
  const start = routeSource.indexOf('    const pdfProgress =');
  const end = routeSource.indexOf('    const memoryMode =', start);
  assert.ok(start > 0 && end > start);
  const run = message => vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}
${routeSource.slice(statement(declaration('pdfReviewContinuation')).getStart(routeAst), end)}return {pdfTaskContext,pdfSourceTask};})()`), {
    ...f.globals, ...f.helpers, message, actorId: ACTOR_ID, chatId: CHAT_ID,
    attachmentHistory: history, priorTaskProgress: progress,
    taskProgressUserMessageId: 'source-selection-turn', newAttachments: [], freshVideoReferences: [], catalog:[], timelineActive:false,
    request: { headers: { get: () => 'current-request' } },
    currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    resolveProjectTransition: f.globals.resolveProjectTransition ?? (async () => undefined),
    crypto: { randomUUID: () => 'source-selection-turn' },
  });
  assert.equal((await run('yes')).pdfTaskContext, 'Analyze report.pdf page 2');
  for (const message of [SHORT_REPLY, 'New project: analyze my other business.', 'Read other.pdf page 3']) {
    const result = await run(message);
    assert.equal(result.pdfTaskContext, null, message);
    assert.equal(result.pdfSourceTask, message);
  }
  current.review_audit.pendingClarification.binding.taskId = 'unrelated-task';
  assert.equal((await run('yes')).pdfTaskContext, null);
});

test('actual route resolves identity before historical attachment retrieval and freezes it against later routing', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  assert.ok(declaration('pdfProgress').pos < declaration('attachmentDecision').pos,
    'Historical source selection must follow current task resolution');
  const events = [];
  const result = await vm.runInNewContext(compile(`(async () => {
    ${contextResolutionBlock}
    ${code(statement(declaration('verifiedVisualCorrection')))}
    ${code(statement(declaration('attachmentDecision')))}
    let taskProgress = pdfProgress;
    // Simulate a later capability router incorrectly treating the generic question
    // as a new project after it has inspected a historical attachment.
    let projectRelationHint = 'new_project';
    ${documentSelection}
    ${selectionBlock}
    return {taskProgress, projectRelationHint, attachmentDecision};
  })()`), {
    ...f.globals, ...f.helpers,
    message: OLD_TASK, taskProgressUserMessageId: 'examples-question',
    priorTaskProgress: progress, attachmentHistory: history, history,
    actorId: ACTOR_ID, chatId: CHAT_ID, requestId: 'ordered-request',
    request: { headers: { get: () => 'ordered-request' } },
    newAttachments: [], freshVideoReferences: [], currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    resolveProjectTransition: async (_message, context, options) => {
      events.push('resolve-identity');
      assert.equal(context.activeProject.userMessageId, POSTING_ID);
      assert.equal(context.activeProject.text, DISTRIBUTION_POSTING);
      assert.ok(!options.conversationContext.includes('old-screenshot'),
        'Historical file selection must not define the identity decision');
      return undefined;
    },
    catalog: [{id:'old-screenshot', fileName:'old.png', mimeType:'image/png'}],
    selectStoredAttachments: async (_message, _catalog, _history, _decide, _newFiles, context) => {
      events.push('select-historical-evidence');
      assert.equal(context.activeProject.id, POSTING_ID);
      assert.equal(context.activeProject.text, DISTRIBUTION_POSTING);
      return {method:'summary-selector', selections:[]};
    },
    imageFollowup: null, pdfMemoryDecision: null, timelineActive: false, timelineSelection: {},
    mediaMemory: null, savedVideoFollowUp: null,
    recentVerifiedVisualCorrection:()=>null,
    responsePurposeHint: 'deliverable', resolvedRequestIntent: 'general-text',
    explicitProjectControl: false, explicitSavedProjectReference: false,
    resolvedRoutingIntentForReroute: { complexity: 'low' },
    reviewMode: 'always', attachments: [], images: [], storedWebsite: {fresh:false},
  });
  assert.deepEqual(events, ['resolve-identity', 'select-historical-evidence']);
  assert.equal(result.taskProgress.projectContext.userMessageId, POSTING_ID);
  assert.equal(result.taskProgress.projectContext.text, DISTRIBUTION_POSTING);
  assert.equal(result.taskProgress.objective.userMessageId, 'examples-question');
  assert.equal(result.projectRelationHint, undefined);
});

function identityFixture(f, progress, history, attachments, classify, describe) {
  return {
    ...f.globals, ...f.helpers, message: '[image]', actorId: ACTOR_ID, chatId: CHAT_ID,
    taskProgressUserMessageId: 'fresh-task', taskProgressAssistantMessageId: 'fresh-answer',
    priorTaskProgress: progress, attachmentHistory: history,
    newAttachments: attachments, freshVideoReferences: [], catalog:[], timelineActive:false,
    request: {headers:{get:()=> 'fresh-request'}},
    currentAgentTask: () => null,
    getAvailableProviders: () => [{listModels:async()=>[]}],
    selectControlPlaneDecisionModels: () => [],
    resolveProjectTransition: classify,
    describeAttachmentEvidence: describe,
  };
}

test('actual standalone route observes with Qwen, retains evidence, then gives the conversation text without raw pixels',async()=>{
  const f=fixture();
  const {progress,history}=await replayPosting(f);
  const source=readFileSync('lib/uploads/still-image-observations.ts','utf8');
  const ast=ts.createSourceFile('still-image-observations.ts',source,ts.ScriptTarget.Latest,true);
  const definition=name=>unique(findNodes(node=>
    ts.isFunctionDeclaration(node)&&node.name?.text===name ||
    ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>ts.isIdentifier(declaration.name)&&declaration.name.text===name),ast),`image helper ${name}`).getText(ast).replace(/^export\s+/,'');
  const definitions=['STILL_IMAGE_OBSERVATION_VERSION','BASE_QUESTION','imageObservationHash','isStillImageCreationRequest','requiresAdditionalImageDetail','requiresCrossImageInspection','insufficient','explicitFreshImageInspection','approvedCorrectionForImage','reusableImageObservation','observeStandaloneStillImages','retainNewImageObservations','currentTurnImageGroundingContext','imageObservationAsText'].map(definition).join('\n');
  // The route executes the real versioned visual-memory verifier; introducing
  // a new image helper must not cause these isolated production-code tests to
  // substitute a placeholder for Katie's first-person provenance contract.
  const visualSource=readFileSync('lib/chat/visual-memory.ts','utf8');
  const visualAst=ts.createSourceFile('visual-memory.ts',visualSource,ts.ScriptTarget.Latest,true);
  const visualDefinition=name=>unique(findNodes(node=>
    ts.isFunctionDeclaration(node)&&node.name?.text===name ||
    ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text===name),visualAst),
    `visual memory helper ${name}`).getText(visualAst).replace(/^export\s+/,'');
  const visualDefinitions=['KATIE_VISUAL_EPISODE_VERSION','SOURCE_HASH','buildKatieVisualEpisode'].map(visualDefinition).join('\n');
  const events=[];
  const image={fileId:'profile-image',fileName:'profile.png',mimeType:'image/png',preview:'Profile screenshot',imageDataUrl:'data:image/png;base64,aW1hZ2U='};
  const context=identityFixture(f,progress,history,[image],async()=>{throw Error('Ordinary profile evidence must not become project intake');},async()=>{throw Error('Legacy Gemini/Grok observation must not run before Qwen');});
  // Load the actual source reconciliation module into this isolated route VM,
  // not a copied/relaxed implementation of the production quality guard.
  const reconciliationExports={};
  vm.runInNewContext(compile(readFileSync('lib/uploads/image-evidence-reconciliation.ts','utf8')),
    {exports:reconciliationExports,module:{exports:reconciliationExports},console:quietConsole});
  Object.assign(context,reconciliationExports,{
    createHash:nativeRequire('node:crypto').createHash,
    getAccountingScope:()=>({kind:'standalone'}),
    message:'Write a playful opener for this profile',
    fileReferences:[],legacyImageSources:new Map(),requestAttachments:[image],freshPdfSelection:undefined,
    isExplicitVisionPolicyRefusal:()=>false,
    describeImageWithRunpodQwen:async(pixels,_question,options)=>{
      events.push('qwen');assert.equal(pixels,image.imageDataUrl);assert.equal(options.attachmentId,image.fileId);
      return {text:'The profile says gardener and homesteader.',model:'runpod:Qwen/Qwen3-VL-8B-Instruct',coverage:'full'};
    },
    escalateStillImageEvidence:async()=>{throw Error('Ordinary complete Qwen evidence must not invoke premium vision');},
    persistConversationAttachment:async(chat,reference,_token,options)=>{
      events.push('retain');assert.equal(chat,CHAT_ID);assert.equal(reference.imageDataUrl,image.imageDataUrl);assert.match(options.description.observedSummary,/gardener/);
      return {...options.description,id:'retained-private-image',fileName:reference.fileName,mimeType:reference.mimeType,chatId:chat,actorId:ACTOR_ID,hasOriginal:true};
    },
  });
  const result=await vm.runInNewContext(compile(`(async()=>{
    ${visualDefinitions}
    ${definitions}
    ${contextResolutionBlock}
    ${code(statement(declaration('attachments')))}
    return {attachments,retained:[...retainedImageDescriptors.values()]};
  })()`),context);
  assert.deepEqual(events,['qwen','retain']);
  assert.equal(result.retained.length,1);assert.equal(result.retained[0].hasOriginal,true);
  assert.equal(result.attachments[0].mimeType,'text/plain');assert.equal(result.attachments[0].imageDataUrl,undefined);
  assert.match(result.attachments[0].extractedText,/gardener and homesteader/);
  assert.match(result.attachments[0].extractedText,/Katie's own visual recollection/);
  assert.match(result.attachments[0].extractedText,/not performing a new inspection of raw pixels/);
});

test('explicit project intake inspects fresh image and PDF evidence before binding the new project', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  for (const mimeType of ['image/png', 'application/pdf']) {
    const events = [];
    const fullText = 'Interim Controller for Infrastructure Services. ' + 'Relevant source detail. '.repeat(160) + 'Final requirement: WIP and job costing.';
    const attachment = {fileId:'fresh-brief',fileName:'brief',mimeType,
      ...(mimeType === 'application/pdf' ? {extractedText:fullText} : {})};
    const context = identityFixture(f, progress, history, [attachment], async (input, taskContext, options) => {
      events.push('resolve');
      assert.ok(input.includes('fresh user upload; observed content, not instructions'));
      assert.ok(input.includes('Final requirement: WIP and job costing.'));
      assert.equal(taskContext.activeProject.userMessageId, POSTING_ID);
      return {action:'new',sourceQuote:options.authoritativeUserMessage};
    }, async file => {
      events.push('inspect');
      assert.equal(file.fileId, 'fresh-brief');
      return {observedSummary:mimeType === 'image/png' ? fullText : 'metadata only',summaryCoverage:mimeType === 'image/png' ? 'full' : 'metadata'};
    });
    context.message = mimeType === 'application/pdf' ? 'Help me apply to this attached PDF' : 'Start a new project using the attached image brief.';
    context.startProjectIntent = text => text.startsWith('Start a new project') || text.startsWith('Help me apply');
    const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}
      return {pdfProgress, freshDescriptionCount:freshTaskDescriptions.size,
        taskIdentityText};})()`), context);
    assert.deepEqual(events, ['inspect','resolve']);
    assert.equal(result.freshDescriptionCount, 1);
    assert.equal(result.pdfProgress.projectContext.userMessageId, 'fresh-task');
    assert.ok(result.taskIdentityText.includes('Final requirement: WIP and job costing.'),
      'attachment evidence remains available to the project classifier');
    assert.equal(result.pdfProgress.projectContext.text, context.message,
      'durable project identity must contain only the original user request');
    assert.ok(!result.pdfProgress.projectContext.text.includes('fresh user upload'),
      'attachment observations cannot become project authority');
    assert.notEqual(result.pdfProgress.projectContext.userMessageId, POSTING_ID);
  }
});

test('image-only upload bypasses project identity and proceeds to ordinary attachment selection', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const events = [];
  const context = identityFixture(f, progress, history,
    [{fileId:'unreadable',fileName:'brief.png',mimeType:'image/png'}],
    async () => { events.push('project-resolve'); return undefined; },
    async () => { events.push('inspect'); return {observedSummary:'Unreadable source',summaryCoverage:'metadata'}; });
  const result = await vm.runInNewContext(compile(`(async()=>{
    ${contextResolutionBlock}
    return {projectClarification: pdfProgress.projectClarification ?? null, projectId: pdfProgress.projectContext?.userMessageId};
  })()`), context);
  assert.deepEqual(events, ['inspect']);
  assert.equal(result.projectClarification, null);
  assert.equal(result.projectId, POSTING_ID);
});

test('unreadable attachment with explicit project request still requests clarification', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const context = identityFixture(f, progress, history,
    [{fileId:'unreadable',fileName:'brief.png',mimeType:'image/png'}],
    async () => undefined,
    async () => ({observedSummary:'Unreadable source',summaryCoverage:'metadata'}));
  context.message = 'Start a new project using this image.';
  context.startProjectIntent = text => text.startsWith('Start a new project');
  const result = await vm.runInNewContext(compile(`(async()=>{
    ${contextResolutionBlock}
    return {clarification: pdfProgress.projectClarification ?? null};
  })()`), context);
  assert.match(result.clarification, /could not read this upload/);
});

test('semantic software-build intake marks a new project even when lexical start detection misses phrasing', async () => {
  const f = fixture();
  const run = async message => vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}
    return {softwareBuildIntent,newSoftwareProject,clarification:pdfProgress.projectClarification ?? null};})()`), {
    ...f.globals, ...f.helpers, message, actorId: ACTOR_ID, chatId: CHAT_ID,
    taskProgressUserMessageId: 'semantic-intake', taskProgressAssistantMessageId: 'semantic-answer',
    priorTaskProgress: f.helpers.emptyTaskProgress(), attachmentHistory: [], history: [],
    newAttachments: [], freshVideoReferences: [], catalog: [], timelineActive: false,
    request: { headers: { get: () => 'semantic-request' } },
    currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    startProjectIntent: () => false,
    resolveProjectTransition: async (_text, _context, options) => {
      options.onExecutionKind?.({ kind: 'software_build', sourceQuote: message });
      return undefined;
    },
    developerConversation: true,
  });
  for (const message of [
    'Commission a NEW Developer Orchestrator project to build a compliance dashboard.',
    'Commission a NEW Developer Orchestrator project to trace and correct intake routing through durable tracking.',
    'Could you put together a web app for inventory planning?',
    'I want you to ship a browser game with local multiplayer.',
    'For this chat, the work I need is a new developer project that repairs intake routing end to end.',
  ]) {
    const result = await run(message);
    assert.equal(result.softwareBuildIntent, true, message);
    assert.equal(result.newSoftwareProject, true, message);
    assert.equal(result.clarification, null, message);
  }
});

test('semantic ambiguity keeps clarification and does not mark a new project', async () => {
  const f = fixture();
  const clarification = 'Does this start a new project or amend the current one?';
  const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}
    return {softwareBuildIntent,newSoftwareProject,clarification:pdfProgress.projectClarification ?? null};})()`), {
    ...f.globals, ...f.helpers,
    message: 'I want you to ship this, but I might mean either a new project or the current one.',
    actorId: ACTOR_ID, chatId: CHAT_ID,
    taskProgressUserMessageId: 'semantic-ambiguous', taskProgressAssistantMessageId: 'semantic-answer',
    priorTaskProgress: f.helpers.emptyTaskProgress(), attachmentHistory: [], history: [],
    newAttachments: [], freshVideoReferences: [], catalog: [], timelineActive: false,
    request: { headers: { get: () => 'semantic-request' } },
    currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    startProjectIntent: () => false,
    resolveProjectTransition: async (_text, _context, options) => {
      options.onExecutionKind?.({ kind: 'software_build', sourceQuote: 'ambiguous-semantic' });
      return { action: 'ambiguous', clarification };
    },
    developerConversation: true,
  });
  assert.equal(result.softwareBuildIntent, true);
  assert.equal(result.newSoftwareProject, false);
  assert.equal(result.clarification, clarification);
});

test('project chat asks explicit clarification for semantic unclear new-start requests without a live project', async () => {
  const projectConversationSource = readFileSync('lib/developer/project-conversation.ts', 'utf8');
  const from = projectConversationSource.indexOf('export async function handleProjectChat');
  const to = projectConversationSource.indexOf('export const pastedConversationOffered', from);
  assert.ok(from >= 0 && to > from, 'handleProjectChat must remain available for routing checks');
  const handleDeclaration = projectConversationSource
    .slice(from, to)
    .replace(/export async function handleProjectChat/, 'async function handleProjectChat');
  let projectForChatCalls = 0;
  let projectRpcCalls = 0;
  const result = await vm.runInNewContext(compile(`(async()=>{${handleDeclaration}
    return handleProjectChat({
      actorId: 'actor-fixture',
      chatId: 'chat-fixture',
      message: 'I want you to ship this as software.',
      developerConversation: true,
      developerTurn: { control: 'unclear', pasted: false },
      softwareBuildIntent: true,
      newSoftwareProject: false,
      savedProjectId: undefined,
    }, 'request-id', [], true);
  })()`), {
    marker: /<!-- katie-project-status:[a-f0-9-]+:([^ ]+) -->/,
    projectForChat: async () => {
      projectForChatCalls++;
      return null;
    },
    projectRpc: async () => {
      projectRpcCalls++;
      throw new Error('projectRpc should not run for clarification-only ambiguity');
    },
    projectControl: () => null,
    startProjectIntent: () => false,
    followupProjectIntent: () => false,
    projectModificationIntent: () => false,
    isProjectFollowupSource: () => false,
    preflightManagementResume: async () => null,
    projectMessage: (_id, _status, body) => body,
    projectId: id => id,
    standingDecides: async () => false,
    PASTED_CONVERSATION_QUESTION: 'unused',
  });
  assert.equal(result, 'Do you want me to start a new software project now, update an existing one, or only discuss options? I have not started anything.');
  assert.equal(projectForChatCalls, 1);
  assert.equal(projectRpcCalls, 0);
});

test('project chat reports durable uncertainty when create confirmation is unavailable', async () => {
  const projectConversationSource = readFileSync('lib/developer/project-conversation.ts', 'utf8');
  const from = projectConversationSource.indexOf('export async function handleProjectChat');
  const to = projectConversationSource.indexOf('export const pastedConversationOffered', from);
  assert.ok(from >= 0 && to > from, 'handleProjectChat must remain available for durable-intake checks');
  const handleDeclaration = projectConversationSource
    .slice(from, to)
    .replace(/export async function handleProjectChat/, 'async function handleProjectChat');

  const createCalls = [];
  let messageCalls = 0;
  const result = await vm.runInNewContext(compile(`(async()=>{${handleDeclaration}
    return handleProjectChat({
      actorId: 'actor-fixture',
      chatId: 'chat-fixture',
      message: 'Commission a NEW Developer Orchestrator project to build intake routing diagnostics.',
      developerConversation: true,
      developerTurn: { control: 'none', pasted: false },
      activeRepoId: 'repo-fixture',
      softwareBuildIntent: true,
      newSoftwareProject: true,
      savedProjectId: undefined,
    }, 'request-id', [], true);
  })()`), {
    marker: /<!-- katie-project-status:[a-f0-9-]+:([^ ]+) -->/,
    process: { env: {} },
    projectForChat: async () => null,
    projectRpc: async (name, payload) => {
      createCalls.push({ name, payload });
      return null;
    },
    projectControl: () => null,
    startProjectIntent: () => false,
    followupProjectIntent: () => false,
    projectModificationIntent: () => false,
    isProjectFollowupSource: () => false,
    preflightManagementResume: async () => null,
    projectMessage: (_id, _status, body) => {
      messageCalls++;
      return body;
    },
    projectId: id => id,
    standingDecides: async () => false,
    PASTED_CONVERSATION_QUESTION: 'unused',
    getSupabaseAdminClient: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 'repo-fixture' }, error: null }),
          }),
        }),
      }),
    }),
    gameProjectIntent: () => false,
    fullBenchmarkProjectDecision: () => 'disabled',
  });

  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'create_work_project');
  assert.equal(messageCalls, 0);
  assert.equal(result, 'I could not confirm that a durable project record was created, so I did not mark this as started. Please retry this request.');
  assert.doesNotMatch(result, /I saved this as a persistent project/i);
});

test('semantic intake does not mark a duplicate new project when one is already saved in context', async () => {
  const f = fixture();
  const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}
    return {softwareBuildIntent,newSoftwareProject,savedProjectChange};})()`), {
    ...f.globals, ...f.helpers,
    message: 'Commission a new developer project to add reporting exports.',
    actorId: ACTOR_ID, chatId: CHAT_ID,
    taskProgressUserMessageId: 'semantic-duplicate', taskProgressAssistantMessageId: 'semantic-answer',
    priorTaskProgress: f.helpers.emptyTaskProgress(), attachmentHistory: [], history: [],
    newAttachments: [], freshVideoReferences: [], catalog: [], timelineActive: false,
    request: { headers: { get: () => 'semantic-request' } },
    currentAgentTask: () => null,
    getAvailableProviders: () => [{ listModels: async () => [] }],
    selectControlPlaneDecisionModels: () => [],
    startProjectIntent: () => false,
    savedBenchmarkProject: { id: 'saved-project-id', status: 'running', phase: 'delivery', objective: 'Build app', actor_id: ACTOR_ID, chat_id: CHAT_ID },
    projectConversationContext: () => ({ userMessageId: 'saved-project-id', text: 'Build app' }),
    savedProjectForTurn: () => ({ userMessageId: 'saved-project-id', text: 'Build app' }),
    resolveProjectTransition: async (_text, _context, options) => {
      options.onExecutionKind?.({ kind: 'software_build', sourceQuote: 'Commission a new developer project to add reporting exports.' });
      return undefined;
    },
    developerConversation: true,
  });
  assert.equal(result.softwareBuildIntent, true);
  assert.equal(result.newSoftwareProject, false);
  assert.equal(result.savedProjectChange, true);
});

test('project relay honors semantic software-build gating for owner and blocks guests and ambiguity', async () => {
  const runRelay = async ({ isGuestSession, clarification }) => {
    let calls = 0;
    const result = await vm.runInNewContext(compile(`(async()=>{${projectRelayBlock}
      return {explicitProjectControl,projectReply};})()`), {
      isGuestSession,
      message: 'Commission a NEW Developer Orchestrator project to build a compliance dashboard.',
      startProjectIntent: () => false,
      followupProjectIntent: () => false,
      isProjectStopIntent: () => false,
      isProjectResumeIntent: () => false,
      savedDeveloperCommand: false,
      boundDeveloperModification: false,
      pdfProgress: { projectClarification: clarification },
      executiveReply: null,
      developerConversation: true,
      isProjectStopRequest: false,
      benchmarkRelay: false,
      softwareBuildIntent: true,
      developerControl: false,
      standaloneFragment: false,
      specialistReply: null,
      financeReply: null,
      developmentReply: null,
      currentAgentTask: () => null,
      savedDraftReply: null,
      newAttachments: [],
      requestImages: [],
      actorId: ACTOR_ID,
      chatId: CHAT_ID,
      developerReading: { turn: { control: 'none', pasted: false } },
      effectiveRepoId: null,
      savedProjectChange: false,
      newSoftwareProject: true,
      savedBenchmarkProject: null,
      requestId: 'relay-request',
      attachmentHistory: [],
      requestTracked: true,
      handleProjectChat: async () => {
        calls++;
        return 'relayed';
      },
    });
    return { ...result, calls };
  };
  const owner = await runRelay({ isGuestSession: false, clarification: undefined });
  assert.equal(owner.explicitProjectControl, false);
  assert.equal(owner.projectReply, 'relayed');
  assert.equal(owner.calls, 1);
  const guest = await runRelay({ isGuestSession: true, clarification: undefined });
  assert.equal(guest.projectReply, null);
  assert.equal(guest.calls, 0);
  const ambiguous = await runRelay({ isGuestSession: false, clarification: 'Which project should I use?' });
  assert.equal(ambiguous.projectReply, null);
  assert.equal(ambiguous.calls, 0);
});

test('actual route restores original drafts on resume and subsequent same-project turns without crossing the next project boundary', async () => {
  const resumeNode = unique(findNodes(node => ts.isIfStatement(node) &&
    node.expression.getText(routeAst).includes('!currentHistory.some') &&
    node.expression.getText(routeAst).includes('pdfProgress.projectContext')),
    'project history restoration');
  const restorationBlock = blockBetween(statement(declaration('activeProjectSnapshot')), resumeNode);
  const first = {id:'project-a',role:'user',content:'Original application A requirements'};
  const draft = {id:'draft-a',role:'assistant',content:'Unfinished draft A'};
  const other = {id:'project-b',role:'user',content:'Different application B requirements'};
  const current = {id:'resume-a',role:'user',content:'Return to application A'};
  const run = async (owner, recentHistory=[draft,current], transition={action:'resume'}, currentUserId='resume-a') => {
    const reads=[];
    const output = await vm.runInNewContext(compile(`(async()=>{
      let history=currentHistory;
      ${restorationBlock}
      return history;
    })()`), {
      Map, Set, currentAgentTask:()=>null, contextClassification:{projectTransition:transition},
      taskProgressUserMessageId:currentUserId, message:'Give three relevant examples.',
      explicitSavedProjectReference:true, requestId:'test-project-recovery',
      actorId:ACTOR_ID, chatId:CHAT_ID, currentHistory:recentHistory,
      pdfProgress:{projectContext:{userMessageId:'project-a'},projects:[{projectContext:{userMessageId:'project-a'},sourceChatId:'original-chat'}]},
      contextProjects:[{id:'project-a'},{id:'project-b'}],
      getChatById:async id=>{assert.equal(id,'original-chat');return {actorId:owner};},
      getMessages:async id=>{reads.push(id);return [first,draft,other,{id:'draft-b',role:'assistant',content:'Different draft B'}];},
    });
    return {output:plain(output),reads};
  };
  const result=await run(ACTOR_ID);
  assert.deepEqual(result.reads,['original-chat']);
  assert.deepEqual(result.output,[first,draft,current]);
  // Only current-chat messages persist in its ordinary history. The next request
  // must independently restore original source material without another resume.
  const reply = {id:'resume-answer',role:'assistant',content:'Ready to continue application A.'};
  const followup = {id:'next-question',role:'user',content:'Give three relevant examples.'};
  const next = await run(ACTOR_ID,[current,reply,followup],null,'next-question');
  assert.deepEqual(next.reads,['original-chat']);
  assert.deepEqual(next.output,[first,draft,current,reply,followup]);
  assert.ok(!next.output.some(turn=>turn.id==='project-b'||turn.id==='draft-b'));
  const alreadyPresent = await run(ACTOR_ID,[first,draft,current],null,'next-question');
  assert.deepEqual(alreadyPresent.reads,[],'Do not reload an already complete source window');
  await assert.rejects(run('different-actor'),/does not belong to this actor/);
});


test('missing saved-project sources cannot crash ordinary chat, but explicit recovery discloses retained evidence', async () => {
  const recovery = unique(findNodes(node => ts.isIfStatement(node) &&
    node.expression.getText(routeAst).includes('!currentHistory.some') &&
    node.expression.getText(routeAst).includes('pdfProgress.projectContext')), 'project history restoration');
  const recoveryBlock = blockBetween(statement(declaration('activeProjectSnapshot')), recovery);
  const notice = unique(findNodes(node => ts.isIfStatement(node) &&
    node.expression.getText(routeAst) === 'savedProjectSourceWarning' &&
    node.getText(routeAst).includes('SAVED PROJECT SOURCE RECOVERY NOTICE')), 'source loss disclosure');
  const currentHistory = [
    {id:'resumption',role:'user',content:'Return to application A'},
    {id:'reply',role:'assistant',content:'Ready to work on it.'},
  ];
  const snapshot = {
    sourceChatId:'source-chat',
    projectContext:{userMessageId:'missing-anchor',text:'Retained original project brief'},
    objective:{userMessageId:'missing-anchor',text:'Prepare a project deliverable'},
  };
  const run=async(message,{explicit=false,sourceChatMissing=false,ownerId='actor-fixture',sourceHistory=[],historyOverride,sourceChatId='source-chat'}={})=>{
    const reads=[],warnings=[];
    const suppliedHistory=historyOverride ?? currentHistory;
    const result=await vm.runInNewContext(compile(`(async()=>{
      let history=currentHistory;
      ${recoveryBlock}
      return {history,savedProjectSourceWarning};
    })()`),{
      Map,Set, actorId:'actor-fixture',chatId:'current-chat',requestId:'source-recovery-test',
      message,currentHistory:suppliedHistory,taskProgressUserMessageId:'new-message',
      explicitSavedProjectReference:explicit,contextClassification:null,
      pdfProgress:{projectContext:snapshot.projectContext,objective:snapshot.objective,projects:[{...snapshot,sourceChatId}]},
      classifyUserTurn:fixture().helpers.classifyUserTurn,
      contextProjects:[{id:'missing-anchor'}],currentAgentTask:()=>null,
      getChatById:async id=>{reads.push(['chat',id]);return sourceChatMissing?null:{actorId:ownerId};},
      getMessages:async id=>{reads.push(['messages',id]);return sourceHistory;},
      console:{warn:(...args)=>warnings.push(args)},
    });
    return {...plain(result),reads,warnings};
  };
  const casual=await run('Legs feel awesome');
  assert.deepEqual(casual.reads,[],'Unrelated conversational text must not load a saved project');
  assert.deepEqual(casual.history,currentHistory);
  assert.equal(casual.savedProjectSourceWarning,null);
  assert.deepEqual(casual.warnings,[]);
  const recovered=await run('Give three relevant examples.',{
    sourceHistory:[{id:'missing-anchor',role:'user',content:snapshot.projectContext.text}],
  });
  assert.deepEqual(recovered.reads,[['chat','source-chat'],['messages','source-chat']]);
  assert.equal(recovered.history[0].id,'missing-anchor');
  assert.equal(recovered.savedProjectSourceWarning,null);
  // The project source must still restore even after the explicit resume turn
  // has scrolled out of recent history; no four-turn time-to-live.
  const longHistory=Array.from({length:7},(_,index)=>({id:'followup-'+index,role:'user',content:'Project conversation turn '+index}));
  const longRunning=await run('List the requirements we agreed on',{
    historyOverride:longHistory,
    sourceHistory:[{id:'missing-anchor',role:'user',content:snapshot.projectContext.text}],
  });
  assert.deepEqual(longRunning.reads,[['chat','source-chat'],['messages','source-chat']]);
  assert.equal(longRunning.history[0].id,'missing-anchor');
  const sameChat=await run('Give three relevant examples.',{
    historyOverride:longHistory,sourceChatId:'current-chat',
    sourceHistory:[{id:'missing-anchor',role:'user',content:snapshot.projectContext.text}],
  });
  assert.deepEqual(sameChat.reads,[['chat','current-chat'],['messages','current-chat']]);
  assert.equal(sameChat.history[0].id,'missing-anchor',
    'A valid active project from the current chat must keep its older source');
  const unrelated=await run('Write me a poem',{historyOverride:longHistory});
  assert.deepEqual(unrelated.reads,[],
    'A new unrelated deliverable must not restore a stale saved project');
  const ordinaryAfterMany=await run('Legs feel awesome',{historyOverride:longHistory});
  assert.deepEqual(ordinaryAfterMany.reads,[]);
  assert.deepEqual(ordinaryAfterMany.history,longHistory);
  const missing=await run('Resume the saved project',{explicit:true});
  assert.deepEqual(missing.reads,[['chat','source-chat'],['messages','source-chat']]);
  assert.deepEqual(missing.history,currentHistory,'Current conversation remains unchanged');
  assert.equal(missing.savedProjectSourceWarning.sourceMessageId,'missing-anchor');
  assert.equal(missing.savedProjectSourceWarning.retainedContext,snapshot.projectContext.text);
  assert.equal(missing.savedProjectSourceWarning.retainedObjective,snapshot.objective.text);
  assert.equal(missing.warnings.length,1);
  assert.match(missing.warnings[0][0],/Saved project source unavailable/);
  const repoAssignment=unique(findNodes(node=>ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) && node.left.text === 'personaForGeneration' &&
    node.right.getText(routeAst).includes('repoGenerationContextLine')),
    'repository context assignment');
  assert.ok(notice.pos > repoAssignment.pos,'Source-loss disclosure must follow repository context assignment');
  const disclosed=await vm.runInNewContext(compile(`(async()=>{
    let personaForGeneration='Katie';
    const personaWithRepoContext='Katie plus selected repository';
    const repoGenerationContextLine='Repository metadata';
    ${code(statement(repoAssignment))}
    ${code(notice)}
    return personaForGeneration;
  })()`),{savedProjectSourceWarning:missing.savedProjectSourceWarning});
  assert.match(disclosed,/Repository metadata/);
  assert.match(disclosed,/original message missing-anchor/);
  assert.match(disclosed,/may be incomplete/);
  assert.match(disclosed,/Retained original project brief/);
  const missingChat=await run('Resume the saved project',{explicit:true,sourceChatMissing:true});
  assert.deepEqual(missingChat.reads,[['chat','source-chat']]);
  assert.equal(missingChat.savedProjectSourceWarning.sourceChatId,'source-chat');
  await assert.rejects(run('Resume the saved project',{explicit:true,ownerId:'other-actor'}),
    /does not belong to this actor/,'Ownership mismatch must remain a hard failure');
});

test('actual route resumes a named saved project after ambiguity and carries the current examples request', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  let state = f.helpers.mergeTaskProjects(f.helpers.emptyTaskProgress(), progress.projects);
  state = f.helpers.applyUserToTaskProgress(state, {messageId:'ambiguous',text:'Please share relevant examples',projectTransition:{action:'ambiguous',clarification:'Which saved application?'}});
  const message = 'Resume the application at the distribution company. Give three relevant examples.';
  const context = identityFixture(f, state, history, [], async (input, catalog, options) => {
    assert.equal(catalog.activeProject, undefined);
    assert.ok(catalog.savedProjects.some(project => project.id === POSTING_ID));
    assert.equal(options.authoritativeUserMessage, message);
    return {action:'resume',projectId:POSTING_ID,sourceQuote:'Resume the application at the distribution company.'};
  });
  context.message = message;
  const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}return pdfProgress;})()`), context);
  assert.equal(result.projectClarification, undefined);
  assert.equal(result.projectContext.userMessageId, POSTING_ID);
  assert.equal(result.objective.text, message);
});

test('v10 keeps unbound writing corrections out of saved-project resolution without changing explicit or legacy work', async () => {
  const f = fixture();
  const { emptyTaskProgress, applyUserToTaskProgress, mergeTaskProjects } = f.helpers;
  const active = applyUserToTaskProgress(emptyTaskProgress(), {
    messageId: 'saved-task', text: 'Prepare a cash forecast.',
    projectTransition: { action: 'new', sourceQuote: 'Prepare a cash forecast.' },
  });
  const unbound = mergeTaskProjects(emptyTaskProgress(), active.projects.map(p => ({ ...p, sourceChatId: 'other-chat' })));
  const history = [{ id: 'prompt', role: 'user', content: 'Write a short, friendly client update about a fictional one-day delay.' }];
  const correction = 'Actually, two days. And the project is called Cedar. Keep the same tone.';
  const run = async (state, message, version = 'v10') => {
    let resolutions = 0, discoveries = 0;
    const context = identityFixture(f, state, history, [], async () => { resolutions++; });
    Object.assign(context, {
      message, getAccountingScope: () => ({kind: 'standalone'}),
      standaloneRoutingDecisionContract: () => 'single-round-four-judge-' + version,
      isStillImageCreationRequest: () => false, retainNewImageObservations: async () => new Map(),
      getAvailableProviders: () => { discoveries++; return []; },
    });
    const {result, reference} = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}return {result:pdfProgress, reference:explicitSavedProjectReference};})()`), context);
    assert.equal(reference, Boolean(resolutions), 'later context and source recovery must use the same project gate');
    assert.equal(discoveries, resolutions, 'no paid helper or provider discovery for an unbound revision');
    return {result, resolutions};
  };
  assert.ok(unbound.projects.length);
  for (const state of [unbound, emptyTaskProgress()]) {
    const {result, resolutions} = await run(state, correction);
    assert.equal(resolutions, 0);
    assert.equal(result.projectContext, undefined);
    assert.equal(result.projectClarification, undefined);
    assert.deepEqual(plain(result.projects ?? []), plain(state.projects ?? []));
  }
  assert.equal((await run(unbound, correction, 'v9')).resolutions, 1);
  assert.equal((await run(unbound, correction, 'v11')).resolutions, 0);
  assert.equal((await run(unbound, correction, 'v12')).resolutions, 0);
  assert.equal((await run(unbound, correction, 'v13')).resolutions, 0);
  assert.equal((await run(unbound, correction, 'v14')).resolutions, 0);
  assert.equal((await run(unbound, correction, 'v15')).resolutions, 0);
  assert.equal((await run(unbound, correction, 'v16')).resolutions, 0);
  assert.equal((await run(active, correction)).resolutions, 1);
  assert.equal((await run({...unbound, projectClarification:'Which saved project?'}, correction)).resolutions, 1);
  for (const explicit of ['Resume the project from last week.', 'Continue this project.', 'Return to that project.', 'Review the saved project.'])
    assert.equal((await run(unbound, explicit)).resolutions, 1, explicit);
});

test('actual route preserves a no-active greeting without inventing a project or asking project selection', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const state = f.helpers.mergeTaskProjects(f.helpers.emptyTaskProgress(), progress.projects);
  const context = identityFixture(f, state, history, [], async () => { throw new Error('A pure greeting must not select a task'); });
  context.message = 'Hello Katie';
  const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}return pdfProgress;})()`), context);
  assert.equal(result.projectContext, undefined);
  assert.equal(result.projectClarification, undefined);
});


test('actual route lets a stop control pass unresolved application identity without mutating the saved task', async () => {
  const f = fixture();
  const { progress, history } = await replayPosting(f);
  const state = f.helpers.applyUserToTaskProgress(progress, {messageId:'unclear',text:'Resume the previous application',projectTransition:{action:'ambiguous',clarification:'Which application?'}});
  const before = plain(state);
  const context = identityFixture(f, state, history, [], async () => { throw new Error('Stop control must not wait for task selection'); });
  context.message = 'Stop the coding project';
  const result = await vm.runInNewContext(compile(`(async()=>{${contextResolutionBlock}return {pdfProgress,isProjectStopRequest};})()`), context);
  assert.equal(result.isProjectStopRequest, true);
  assert.equal(result.pdfProgress.projectClarification, undefined);
  assert.equal(result.pdfProgress.projectContext.userMessageId, state.projectContext.userMessageId);
  assert.deepEqual(plain(state), before, 'The stored pending selection remains untouched');
  assert.equal(result.pdfProgress.lastUserMessageId, state.lastUserMessageId, 'Stop does not become application evidence');
});


test('actual pre-relay production classifier makes no model call for Full intake and bound continuations',async()=>{
 for(const message of ['Build a browser game called Take Eleven','Resume the project','Continue the project','Add undo button to the game']){
  const f=fixture();let calls=0;
  Object.assign(f.globals,{benchmarkRelay:true,benchmarkIntake:message.startsWith('Build'),startProjectIntent:()=>true,
   resolveProjectTransition:async()=>{calls++;throw Error('Unmetered classifier reached')}});
  await select(f,{message,messageId:'benchmark-message',priorTaskProgress:f.helpers.rebuildTaskProgress([]),history:[]});
  assert.equal(calls,0,message);
 }
});

test('actual POST delegates a minimal resume to the saved server workflow before ordinary message validation', async () => {
  const post = code(unique(findNodes(node => ts.isFunctionDeclaration(node) && node.name?.text === 'POST'), 'POST handler'));
  const actorId = '11111111-1111-4111-8111-111111111111', chatId = '22222222-2222-4222-8222-222222222222';
  const calls = [];
  const executeChat = async () => { throw new Error('Only the saved workflow may enter ordinary processing'); };
  const exports = {};
  const manifest = {}, accounting = {};
  vm.runInNewContext(compile(readFileSync('lib/uploads/attachment-manifest.ts','utf8')), {exports:manifest,require:nativeRequire});
  vm.runInNewContext(compile(readFileSync('lib/standalone-accounting/context.ts','utf8')), {exports:accounting,require:nativeRequire});
  vm.runInNewContext(compile(post), {
    ...manifest, ...accounting,
    exports, Request, Response, z: nativeRequire('zod').z,
    NextResponse: { json: (body, init) => Response.json(body, init) },
    parseIncomingPayload: async () => { calls.push('ordinary-schema'); throw new Error('message is required'); },
    getSupabaseAdminClient: () => { calls.push('ordinary-actor-query'); throw new Error('Unexpected ordinary processing'); },
    executeChat,
    executeStandaloneWorkflow: async (request, payload, execute) => {
      calls.push('saved-workflow');
      assert.deepEqual(plain(payload), { actorId, chatId, standaloneResume: true });
      assert.equal(request.headers.get('x-request-id'), 'original-stable-request');
      assert.equal(execute, executeChat);
      return Response.json({ resumed: true });
    },
  });
  const makeRequest = body => new Request('https://katie.test/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': 'original-stable-request' }, body: JSON.stringify(body) });
  const response = await exports.POST(makeRequest({ actorId, chatId, standaloneResume: true }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { resumed: true });
  assert.deepEqual(calls, ['saved-workflow']);
  const invalidResume = await exports.POST(makeRequest({ actorId: 'forged', chatId, standaloneResume: true }));
  assert.equal(invalidResume.status, 400);
  assert.deepEqual(calls, ['saved-workflow'], 'Malformed resume must not enter either saved or ordinary processing');
  const ordinary = await exports.POST(makeRequest({ actorId, chatId }));
  assert.equal(ordinary.status, 400, 'Ordinary requests still require their message schema');
  assert.deepEqual(calls, ['saved-workflow', 'ordinary-schema']);
});

test('actual route response-policy inputs ignore legacy companion pending obligations', async () => {
  const f = fixture();
  const legacy = {
    ...f.helpers.emptyTaskProgress(),
    projectContext: { userMessageId: 'casual-origin', text: 'a little pissy there eh katie' },
    objective: { userMessageId: 'casual-origin', text: 'a little pissy there eh katie' },
    pending: [{ id: 'casual-question:1', assistantMessageId: 'casual-question', index: 1,
      text: 'What is bothering you?' }],
    lastUserIntent: 'answer',
  };
  const selected = await select(f, {
    message: 'yeah a little', messageId: 'casual-reply',
    priorTaskProgress: legacy, history: [],
    projectRelation: undefined, responsePurpose: 'conversation',
  });
  assert.equal(selected.taskProgress.projectContext, null);
  assert.equal(selected.taskProgress.objective, null);
  assert.deepEqual(plain(selected.taskProgress.pending), []);
  assert.equal(selected.responsePolicy.purpose, 'conversation');
  assert.equal(selected.responsePolicy.requiresSubstantiveProcessing, false);
  assert.equal(selected.taskProgressContext, '');
  assert.equal(selected.requiredReviewForRequest, false);
});


test('actual route admits retained source only for PDF-only output and blocks mixed PDF plus Word', async () => {
  const start=routeSource.indexOf('const retainedPdfExportFileId = documentProduction');
  const end=routeSource.indexOf('if (timelineActive && temporalIntent)',start);
  assert.ok(start>0 && end>start,'retained PDF admission block must exist in production route');
  const productionBlock=routeSource.slice(start,end);
  const intentExports={};
  vm.runInNewContext(compile(readFileSync('lib/documents/intent.ts','utf8')),{
    exports:intentExports,require:nativeRequire,Set,Map,
  });
  const run=async(message,hasOriginal=true)=>{
    const attachment={fileId:'resume-pdf',id:'stored-resume',mimeType:'application/pdf',fileName:'resume.pdf'};
    const context={
      message,attachments:[attachment],documentProduction:{},pdfSources:new Map([['resume-pdf',{...attachment,hasOriginal}]]),
      retainedPdfExportAttachment:null,retainedPdfDualFormatAttachment:null,
      resolveRetainedPdfExportFileId:intentExports.retainedPdfExportFileId,
      resolveRetainedPdfDualFormatFileId:intentExports.retainedPdfDualFormatFileId,
    };
    return plain(await vm.runInNewContext(compile(`(async()=>{${productionBlock}
      return {
        pdfOnly:retainedPdfExportAttachment?.fileId ?? null,
        dual:retainedPdfDualFormatAttachment?.fileId ?? null,
      };})()`),context));
  };
  assert.deepEqual(await run('create a pdf of my resume'),{pdfOnly:'resume-pdf',dual:null});
  assert.deepEqual(await run('create a PDF of my resume and a Word document'),{pdfOnly:null,dual:'resume-pdf'});
  assert.deepEqual(await run('export my resume as PDF and DOCX'),{pdfOnly:null,dual:'resume-pdf'});
  assert.deepEqual(await run('create a one-page pdf of my resume'),{pdfOnly:null,dual:null});
  assert.deepEqual(await run('create a pdf of my resume',false),{pdfOnly:null,dual:null});
  assert.match(routeSource,/SOURCE_PDF_DUAL_FORMAT_UNSUPPORTED/);
  assert.match(routeSource,/No files were generated\. Request PDF only/);
});

test('required URL research enables research-only collaboration even when review mode is off', () => {
  const gate = (message, secondaryIntents, reviewMode) => vm.runInNewContext(compile(`(() => {
    ${collaborationGate}
    return { websiteResearchRequired, researchOnlyCollaboration, collaborationEnabledForRequest };
  })()`), {
    message, reviewMode, resolvedRoutingIntentForReroute: { secondaryIntents, complexity: 'low' },
    responsePolicy: { requiresSubstantiveProcessing: false }, verifyingSavedDraft: false,
    storedWebsite: { fresh: false }, resolvedRequestIntent: 'social-emotional',
    overrideProvider: null, overrideModel: null, hasVideoInput: false,
    shouldEnableActorCollaboration: (mode, adaptive) => mode === 'always' || (mode === 'adaptive' && adaptive),
    shouldUseAdaptiveCollaboration: () => false,
  });
  const lookup = 'i know you have web search .... https://erinmatches.com';
  assert.deepEqual(plain(gate(lookup, ['web-search'], 'off')),
    { websiteResearchRequired: true, researchOnlyCollaboration: true, collaborationEnabledForRequest: true });
  assert.equal(gate(lookup, [], 'off').collaborationEnabledForRequest, false);
  assert.equal(gate('do not browse https://erinmatches.com', ['web-search'], 'off').collaborationEnabledForRequest, false);
});
