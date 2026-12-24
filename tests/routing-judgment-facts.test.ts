import { decodeJudgePurpose, judgeSchema, offeredJudgeBases, strictJudgeChatSchema } from '@/lib/router/routing-recovery';
import {ProviderResponseError} from '@/lib/providers/response-errors';
import incidentDec13 from './fixtures/routing-validation-dec13.json';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import captured from './fixtures/routing-matrix-captured-judgments-dec3.json';
import { mentionsExactRoutingModel, routingJudgmentFactValidator, routingJudgeRationaleDefect, originalRoutingJudgeEvidence, conversationRatingRows, validateConversationQualification } from '@/lib/router/routing-judgment-facts';
import * as matrixModule from '@/lib/router/capability-matrix';
import type { RoutingCapabilityMatrix } from '@/lib/router/capability-matrix';
import * as economics from '@/lib/router/control-plane-economics';
import { chooseRoutingWithLLM, type CandidateMetadata, type ProviderName } from '@/lib/router/model-intent';
import { getAccountingScope, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import type { RegistryRoutingModel } from '@/lib/models/registry';
import { getModelPrice } from '@/lib/standalone-accounting/pricing';
import { freezePreparedRequest, type FrozenPreparedRequest } from '@/lib/standalone-accounting/estimate';
import type { LedgerAttempt } from '@/lib/standalone-accounting/types';
import type { RoutingEvidence } from '@/lib/router/observed-evidence';

const cloneMatrix = () => structuredClone(captured.cases[0].matrix) as unknown as RoutingCapabilityMatrix;
function syntheticMatrix() {
  const matrix = cloneMatrix();
  matrix.providers = ['openai', 'anthropic'];
  matrix.ratingColumns = [['reasoning_depth', 'fixture', 'Synthetic fixture only', 'high'],
    ['instruction_following', 'fixture', 'Synthetic fixture only', 'high']];
  matrix.rows = [[0, 'fixture-alpha', 0, [2000, 10000], [[8, 7], 0]],
    [1, 'fixture-beta', 0, [250, 2000], [[6, 5], 0]]];
  return matrix;
}
function judgment(reason = 'Comparative response quality is uncertain.') {
  return { selected: { provider: 'openai', model: 'fixture-alpha' },
    selection_justification: 'Plausible task fit; comparative response quality is unverified.',
    alternatives: [{ provider: 'anthropic', model: 'fixture-beta', why_not_selected: reason,
      quality_qualified: true, qualification_reason: 'Plausibly meets the same requirements; outcomes are unknown.' }],
    quality_qualification: { selected_fit: 'Fit is an uncertain inference.', comparative_uncertainty: 'Unknown outcomes.' } };
}
const issues = (matrix: RoutingCapabilityMatrix, value: unknown) => routingJudgmentFactValidator(matrix)(value);

test('known-tariff direction is checked against the alternative and selected rows, without ranking them', () => {
  const matrix = syntheticMatrix();
  assert.deepEqual(issues(matrix, judgment('Higher cost tier for comparable reasoning depth.')),
    [{ code: 'contradicted_tariff_comparison', model: 'anthropic:fixture-beta' }]);
  assert.deepEqual(issues(matrix, judgment('Lower listed tariffs; comparative quality is uncertain.')), []);
  assert.deepEqual(issues(matrix, judgment('Not known to be cheaper for the completed task.')), []);
  const equal = syntheticMatrix(); equal.rows[1][3] = [2000, 10000];
  assert.equal(issues(equal, judgment('Higher cost than the selected model.'))[0]?.code, 'contradicted_tariff_comparison');
  const mixed = syntheticMatrix(); mixed.rows[1][3] = [4000, 5000];
  assert.deepEqual(issues(mixed, judgment('Higher cost for the expected input/output mix.')), [],
    'opposing input/output prices cannot establish a contradiction without a usage mix');
  const tiered = syntheticMatrix(); tiered.rows[1][3] = [250, 2000, '-', '-', '-', '-', '-', '-', [[100, 6000, 20000]]];
  assert.deepEqual(issues(tiered, judgment('Higher cost for this context.')), [],
    'a base tariff cannot establish a universal direction when a supplied tier crosses it');
  const cached = syntheticMatrix(); cached.rows[0][3] = [2000, 10000, 50]; cached.rows[1][3] = [250, 2000, 200];
  assert.deepEqual(issues(cached, judgment('Higher cost when nearly all input tokens are cached; cache-read tariff is greater.')), [],
    'independent review: input/output dominance cannot refute a cache-dependent comparison');
});

test('fact admission follows explicit model identity rather than argument order or provider', () => {
  const matrix = syntheticMatrix();
  const value = judgment('The selected model is cheaper than fixture-beta.');
  assert.equal(issues(matrix, value)[0]?.code, 'contradicted_tariff_comparison');
  value.alternatives[0].why_not_selected = 'fixture-alpha has higher listed tariffs than fixture-beta.';
  assert.deepEqual(issues(matrix, value), []);
  const renamed = syntheticMatrix();
  renamed.providers = [...renamed.providers].reverse();
  const swapped = judgment('Higher cost tier for comparable reasoning depth.');
  swapped.selected.provider = 'anthropic'; swapped.alternatives[0].provider = 'openai';
  assert.equal(issues(renamed, swapped)[0]?.code, 'contradicted_tariff_comparison', 'same facts, same rejection across providers');
});

test('absence of prices stays unknown and an explicit denial is not a cheapness claim', () => {
  const matrix = syntheticMatrix(); matrix.rows[1][3] = '-';
  assert.deepEqual(issues(matrix, judgment('Tariffs are unknown, so no cheaper or costlier claim is made.')), []);
  assert.equal(issues(matrix, judgment('Tariffs are unknown, so no cheaper or costlier claim is made; higher cost nonetheless.'))[0]?.code,
    'unknown_tariff_comparison');
  assert.deepEqual(issues(matrix, judgment('Comparative cost and quality are unknown.')), []);
  assert.equal(issues(matrix, judgment('Its tariffs are known.'))[0]?.code, 'missing_tariff');
  assert.equal(issues(matrix, judgment('Quality is unknown, tariffs are known.'))[0]?.code, 'missing_tariff');
  assert.deepEqual(issues(matrix, judgment('No known tariffs are supplied; cost comparison remains unknown.')), []);
  assert.deepEqual(issues(matrix, judgment('With no inline tariffs listed, its cost cannot be compared.')), []);
});

test('model references do not borrow facts from a shorter family or dotted version', () => {
  assert.equal(mentionsExactRoutingModel('claude-opus-5-5 tariffs are higher.', 'claude-opus-5'), false);
  assert.equal(mentionsExactRoutingModel('claude-opus-5-5 tariffs are higher.', 'claude-opus-5-5'), true);
  assert.equal(mentionsExactRoutingModel('Compared with fixture-alpha.', 'fixture-alpha'), true);
  assert.equal(mentionsExactRoutingModel('Compared with fixture-alpha.2', 'fixture-alpha'), false);
  assert.equal(mentionsExactRoutingModel('anthropic:CLAUDE-OPUS-5 tariffs unknown.', 'claude-opus-5'), true);
});

test('claimed dimensions require their own named rating cell; inference and explicit absence remain admissible', () => {
  const matrix = syntheticMatrix();
  assert.equal(issues(matrix, judgment('Lower emotional nuance rating than selected.'))[0]?.dimension, 'emotional_intelligence');
  assert.deepEqual(issues(matrix, judgment('Emotional fit is an uncertain inference; no emotional rating is supplied.')), []);
  assert.deepEqual(issues(matrix, judgment('No measured reasoning or conversational rating supports a comparison.')), []);
  const value = judgment();
  value.quality_qualification.selected_fit = 'Highest reasoning_depth and emotional handling scores among qualified candidates.';
  assert.equal(issues(matrix, value)[0]?.dimension, 'emotional_intelligence');
  value.quality_qualification.selected_fit = 'Instruction following score 7 and reasoning_depth 8 support a provisional fit.';
  assert.deepEqual(issues(matrix, value), []);
  value.quality_qualification.selected_fit = 'Instruction following score 9 supports a provisional fit.';
  assert.equal(issues(matrix, value)[0]?.code, 'contradicted_rating');
  value.quality_qualification.selected_fit = '9/10 on emotional intelligence.';
  assert.equal(issues(matrix, value)[0]?.code, 'missing_rating');
  value.quality_qualification.selected_fit = 'Instruction following rating is unknown, not an average 5.';
  assert.deepEqual(issues(matrix, value), []);
  matrix.rows[0][4] = [[8, '-'], 0];
  value.quality_qualification.selected_fit = 'Instruction following score 7.';
  assert.equal(issues(matrix, value)[0]?.code, 'missing_rating', 'another dimension or model cannot supply this cell');
  value.quality_qualification.selected_fit = 'No emotional rating is supplied, instruction following score 7.';
  assert.equal(issues(matrix, value)[0]?.dimension, 'instruction_following', 'an unrelated denial cannot hide a positive assertion');
});

test('named column ordering and confidence overrides govern numeric rating validation', () => {
  const matrix = syntheticMatrix();
  matrix.ratingColumns!.reverse();
  matrix.rows[0][4] = [[[7, 'low'], 8], 0];
  const value = judgment();
  value.quality_qualification.selected_fit = 'Instruction_following rating 7 and reasoning_depth score 8.';
  assert.deepEqual(issues(matrix, value), []);
  value.quality_qualification.selected_fit = 'Instruction_following rating 8.';
  assert.equal(issues(matrix, value)[0]?.code, 'contradicted_rating');
});

const parsedPublic = (text: string) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
type CapturedCase = typeof captured.cases[number];
async function replay(t: TestContext, fixture: CapturedCase, options: {
  recoveryFailure?: Error; saved?: Map<string, LedgerAttempt>; disabledModel?: string; requestEvidence?: RoutingEvidence; expectedCalls?: number; reliable?: boolean; sourceGrounded?: boolean; typed?: boolean; v8?: boolean; v9?: boolean; v10?: boolean; v11?: boolean; v12?: boolean; v13?: boolean; v14?: boolean; v15?: boolean; v16?: boolean; v17?: boolean; context?: string; recoveryText?: string; recoveryModel?: string; recoveryProvider?: ProviderName;
} = {}) {
  const matrix = fixture.matrix as unknown as RoutingCapabilityMatrix;
  t.mock.method(matrixModule, 'buildRoutingCapabilityMatrix', () => matrix);
  t.mock.method(economics, 'rankControlPlaneByActualCost', async (...args: Parameters<typeof economics.rankControlPlaneByActualCost>) => {
    const [candidates, , , , onSaved] = args;
    const saved = options.saved?.get(candidates[0].provider.name);
    if (saved) onSaved?.(saved);
    return candidates;
  });
  const calls: Array<{ provider: string; model: string; input: string; activity?: string; routingJudge?: true }> = [];
  const logged: Array<{ label: string; data: Record<string, unknown> }> = [];
  t.mock.method(console, 'info', (label: string, data: Record<string, unknown>) => { logged.push({ label, data }); });
  t.mock.method(console, 'warn', (label: string, data: Record<string, unknown>) => { logged.push({label,data}); });
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Captured replay must not reach a network or paid provider.'); });
  const providers = fixture.judgments.map(original => {
    const name = original.provider as ProviderName;
    const provider: LlmProvider = {
      name, listModels: async () => [original.model],
      generate: async (params: ChatGenerateParams) => {
        const scope = getAccountingScope();
        assert.ok(params.modelId, 'every captured judge must have an exact model ID');
        if (options.v8) {
          assert.equal(params.routingJudgeV8, true);
          assert.ok(params.routingRecoverySchema);
          assert.equal(Boolean(params.routingJudgeChatSchema), Boolean(options.v13));
          assert.equal(Boolean(params.routingJudgeMessageSchema), Boolean(options.v15));
          if (options.v16) {
            const shape = JSON.parse(params.user.split('\n').find(line => line.startsWith('{"understanding":'))!);
            const input = JSON.parse(params.user.split('\n').at(-1)!);
            assert.equal(input.response_purpose_rules.measured_dialogue_cells === 0, input.conversation_evidence.length === 0);
            assert.notEqual(shape.selected.model, shape.comparison.model);
            for (const schema of [params.routingRecoverySchema, params.routingJudgeChatSchema, params.routingJudgeMessageSchema]) {
              const properties = schema!.properties as Record<string, {properties: Record<string, unknown>}>;
              assert.deepEqual(Object.keys(properties), ['understanding','quality_qualification','selected','comparison','selection_justification']);
              assert.deepEqual(Object.keys(shape), Object.keys(properties));
              for (const key of ['understanding','quality_qualification','selected']) {
                assert.deepEqual(Object.keys(shape[key]), Object.keys(properties[key].properties));
              }
              assert.equal(Object.keys(shape.quality_qualification)[0], 'purpose');
            }
          }
        }
        calls.push({ provider: name, model: params.modelId, input: params.user, routingJudge: params.routingJudge,
          activity: scope?.kind === 'standalone' ? scope.context.activity : undefined });
        if(options.recoveryFailure && params.modelId === options.recoveryModel)throw options.recoveryFailure;
        return { text: params.modelId === (options.recoveryModel ?? 'gpt-5.4-mini') && options.recoveryText !== undefined ? options.recoveryText : original.publicText ?? '', model: params.modelId, provider: name };
      },
    };
    return { provider, modelId: original.model };
  });
  if (options.recoveryText !== undefined) {
    const alternativeProvider = providers.find(p => p.provider.name === (options.recoveryProvider ?? 'openai'))!;
    providers.push({provider:alternativeProvider.provider,modelId:options.recoveryModel ?? 'gpt-5.4-mini'});
  }
  const candidates: CandidateMetadata[] = matrix.rows.map(row => {
    const facts = matrix.facts[Number(row[2])], modalities = String(facts?.[0] ?? '');
    return { providerName: matrix.providers[Number(row[0])] as ProviderName, modelId: String(row[1]),
      supports_text: modalities[0] === '1', supports_vision: modalities[1] === '1',
      supports_video: modalities[2] === '1', supports_web_search: modalities[3] === '1',
      supports_image_generation: modalities[4] === '1', reasoning_depth_tier: 'medium', speed_tier: 'medium',
      cost_tier: 'medium', specialization_tags: [], prior_score: 0 };
  });
  const registryLookup = new Map(candidates.map(candidate => [`${candidate.providerName}:${candidate.modelId}`,
    { provider_name: candidate.providerName, model_id: candidate.modelId, supports_text: candidate.supports_text,
      supports_vision: candidate.supports_vision, supports_video: candidate.supports_video,
      supports_web_search: candidate.supports_web_search, supports_image_generation: candidate.supports_image_generation,
      ...(options.disabledModel === `${candidate.providerName}:${candidate.modelId}` ? {routing_eligibility: 'disabled'} : {}),
    } as RegistryRoutingModel]));
  // The production caller removes disabled models before passing the current
  // eligible pool. Restoring old evidence must never reintroduce that model.
  const eligibleCandidates = candidates.filter(candidate =>
    `${candidate.providerName}:${candidate.modelId}` !== options.disabledModel);
  const result = await runWithStandaloneAccounting({ userId: 'fixture-owner', actorId: 'fixture-actor',
    chatId: 'fixture-chat', requestId: fixture.requestId }, () => chooseRoutingWithLLM({
    prompt: fixture.prompt, conversationContext: options.context, intent: 'general-text', routing_mode: fixture.routingMode as 'best_value',
    consolidatedDecision: true, singleRoundDecision: true, reliableQualityRouting: options.reliable, sourceGroundedConversation: options.sourceGrounded, typedConversationEvidence: options.typed, groundedJudgeBrief: options.v8, comparisonRequired: options.v9, purposeScopedEvidence: options.v10, scopedComparisons: options.v11, availableEvidenceOnly: options.v12, strictChatJudgments: options.v13, purposeTypedJudgments: options.v14, strictMessageJudgments: options.v15, evidenceFirstJudgments: options.v16, rationaleGrounding: options.v17, qualityAwareConversation: options.typed, candidates: eligibleCandidates, decisionProviders: providers, registryLookup,
    ...(options.requestEvidence ? {requestEvidence: options.requestEvidence} : {}),
    modalityFlags: { has_images: false, has_video_input: false }, hardRouteContext: { hard_rule_applied: false, rule: '' },
    preferenceProfile: { prioritize_best_model_for_task: true, quality_over_cost_for: [], prefer_efficient_for: [],
      use_specialization_when_relevant: true, avoid_cost_or_speed_dominance_for_depth_tasks: true, hard_constraints_are_non_negotiable: true },
  }));
  const expectedCalls = options.expectedCalls ?? 4;
  assert.equal(calls.length, expectedCalls, 'only original decisions with valid saved inputs may reach their provider');
  assert.equal(new Set(calls.map(call => `${call.provider}:${call.model}`)).size, expectedCalls);
  assert.equal(new Set(calls.map(call => call.activity)).size, expectedCalls);
  for (const call of calls) {
    assert.equal(call.routingJudge, true);
    const sent = JSON.parse(call.input.slice(call.input.lastIndexOf('\n\n') + 2));
    assert.deepEqual(sent.candidate_matrix, matrix, 'validation uses the exact matrix supplied to every judge');
  }
  return { result, logged, calls };
}

for (const fixture of captured.cases.filter(fixture => fixture.label !== 'Dec4-reasoning-resource-schedule')) test(`${fixture.label}: exact captured false facts supply no vote or recovery candidate`, async t => {
  const matrix = fixture.matrix as unknown as RoutingCapabilityMatrix;
  const validation = fixture.judgments.map(original => ({ ...original,
    issues: original.publicText ? issues(matrix, parsedPublic(original.publicText)) : [] }));
  const bad = validation.filter(original => original.issues.length);
  assert.ok(bad.some(original => original.provider === 'grok'), 'the captured tariff reversal or invented emotional rating is rejected');
  if (fixture.label === 'B-financial-accrual-cash') {
    for (const name of ['google', 'grok']) assert.ok(validation.find(original => original.provider === name)!.issues
      .some(issue => issue.code === 'contradicted_tariff_comparison'), `${name}'s exact false tariff direction is detected`);
  } else assert.ok(validation.find(original => original.provider === 'grok')!.issues
    .some(issue => issue.code === 'missing_rating' && issue.dimension === 'emotional_intelligence'));
  assert.equal(validation.find(original => original.provider === 'anthropic')!.issues.length, 0,
    'the supplied own-row ratings, correctly directed tariffs and explicit uncertainty survive');
  const { result, logged } = await replay(t, fixture);
  assert.equal(result.accepted, true, 'a remaining original judgment supplies a qualified selection');
  if (!result.accepted) return;
  const badJudges = new Set(bad.map(original => `${original.provider}:${original.model}`));
  assert.equal(badJudges.has(`${result.decisionProviderName}:${result.decisionModelId}`), false);
  assert.ok((result.qualifiedAlternatives ?? []).every(alternative => alternative.judges.every(judge => !badJudges.has(judge))),
    'invalid judgments cannot contribute alternatives or alternative qualification');
  const decision = logged.find(entry => entry.label === '[RoutingJudges] decision')!.data;
  assert.ok(Number(decision.validJudges) >= 1);
  assert.ok(Number(decision.validJudges) <= 4 - bad.length);
});

// Controlled durable records use the real captured public judgments/matrices
// and provider transport shapes, without persisting any private chat context.
function savedJudges(fixture: CapturedCase, matrices?: Map<string, RoutingCapabilityMatrix>) {
  return new Map<string, LedgerAttempt>(fixture.judgments.map((judge, lane) => {
    const user = 'Original routing fixture\n\n' + JSON.stringify({prompt: fixture.prompt,
      routing_mode: fixture.routingMode, candidate_matrix: matrices?.get(judge.provider) ?? fixture.matrix});
    const provider = judge.provider as ProviderName;
    const endpoint = provider === 'anthropic' ? '/v1/messages' : provider === 'google'
      ? `/v1beta/models/${judge.model}:generateContent` : '/v1/chat/completions';
    const payload = provider === 'google' ? {contents: [{role: 'user', parts: [{text: user}]}], generationConfig: {maxOutputTokens: 4096}}
      : {model: judge.model, messages: [{role: 'user', content: provider === 'openai' ? [{type: 'text', text: user}] : user}], max_tokens: 4096};
    const prepared = freezePreparedRequest(provider, judge.model, endpoint, payload);
    return [provider, {id: `controlled-saved-${lane}`, owner_id: 'fixture-owner', actor_id: 'fixture-actor', chat_id: 'fixture-chat',
      request_id: fixture.requestId, provider, model: judge.model, state: 'settled',
      attempt_key: `control_plane_routing-rerank_judge_${lane}:0`,
      prepared_hash: prepared.hash, prepared_payload: prepared as unknown as Record<string, unknown>} as LedgerAttempt] as const;
  }));
}

function changedReasoningMatrix() {
  const fixture = structuredClone(captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!);
  const row = fixture.matrix.rows.find(row => row[1] === 'claude-sonnet-5-5')! as unknown[];
  // Deliberately synthetic maintenance drift; never published as a real price/rating.
  row[3] = [20000, 100000];
  const ratings = row[4] as unknown[][];
  ratings[0] = ratings[0].map(value => value === '-' ? value : 1);
  return fixture;
}

test('durable judgments retain original matrix facts across maintenance without another lookup or judgment', async t => {
  const original = captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!;
  const current = changedReasoningMatrix();
  const fresh = await replay(t, current);
  assert.equal(fresh.result.accepted, true, 'the separate valid OpenAI judgment survives');
  if (fresh.result.accepted) {
    assert.equal(fresh.result.decisionProviderName, 'openai');
    assert.equal(fresh.result.ranking.some(row => row.modelId === 'claude-sonnet-5-5'), false,
      'the historical Anthropic numeric/tariff claims are false against the changed current matrix');
  }
  assert.equal(fresh.logged.find(row => row.label === '[RoutingJudges] decision')!.data.validJudges, 1);
  const saved = savedJudges(original);
  for (const judge of original.judgments) {
    const bound = originalRoutingJudgeEvidence(saved.get(judge.provider)!, {userId: 'fixture-owner', actorId: 'fixture-actor',
      chatId: 'fixture-chat', requestId: original.requestId, sourceLabel: `${judge.provider}:${judge.model}`,
      prompt: original.prompt, routingMode: original.routingMode});
    assert.deepEqual(bound?.matrix, original.matrix, `${judge.provider}'s own immutable transport input is recovered`);
  }
  const resumed = await replay(t, current, {saved});
  assert.equal(resumed.result.accepted, true);
  if (resumed.result.accepted) assert.deepEqual(resumed.result.selected, {providerName: 'anthropic', modelId: 'claude-sonnet-5-5'});
  assert.equal(resumed.logged.find(row => row.label === '[RoutingJudges] decision')!.data.validJudges, 2);
});

test('mixed durable judges validate against their own old or new matrix, never a shared replacement snapshot', async t => {
  const original = captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!;
  const current = changedReasoningMatrix();
  const newer = parsedPublic(original.judgments.find(judge => judge.provider === 'anthropic')!.publicText!);
  newer.selection_justification = 'Plausible task fit from supplied capabilities; comparative outcomes are unknown.';
  newer.alternatives = [{provider: 'anthropic', model: 'claude-opus-5-5',
    why_not_selected: 'Lower listed input and output tariffs; comparative proof quality is unknown.',
    quality_qualified: true, qualification_reason: 'Plausibly meets the proof requirements; comparative outcomes are unmeasured.'}];
  Object.assign(newer.quality_qualification as Record<string, unknown>, {
    selected_fit: 'Plausible proof-task fit; comparative outcomes unknown.', evidence_basis: 'Uncertain inference from supplied capabilities.',
    cost_after_qualification: 'claude-opus-5-5 has lower listed input and output tariffs than the selected model.'});
  current.judgments.find(judge => judge.provider === 'openai')!.publicText = JSON.stringify(newer);
  const saved = savedJudges(original, new Map([['openai', current.matrix as unknown as RoutingCapabilityMatrix]]));
  const result = await replay(t, current, {saved});
  assert.equal(result.result.accepted, true);
  assert.equal(result.logged.find(row => row.label === '[RoutingJudges] decision')!.data.validJudges, 2,
    'the old higher-Opus claim and new lower-Opus claim each match their actual own input');
});

test('missing or tampered original evidence and current ineligibility reject replay without replacement inference', async t => {
  const original = captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!;
  const current = changedReasoningMatrix();
  for (const fault of ['hash', 'owner', 'matrix', 'ineligible'] as const) {
    const saved = savedJudges(original), attempt = saved.get('anthropic')!;
    if (fault === 'hash') attempt.prepared_hash = '0'.repeat(64);
    if (fault === 'owner') attempt.owner_id = 'another-owner';
    if (fault === 'matrix') {
      const old = attempt.prepared_payload as unknown as FrozenPreparedRequest;
      const prepared = freezePreparedRequest('anthropic', attempt.model, old.endpoint,
        {model: attempt.model, messages: [{role: 'user', content: 'Original routing fixture\n\n' + JSON.stringify({
          prompt: original.prompt, routing_mode: original.routingMode})}], max_tokens: 4096});
      attempt.prepared_payload = prepared as unknown as Record<string, unknown>; attempt.prepared_hash = prepared.hash;
    }
    const result = await replay(t, current, {saved,
      ...(fault === 'ineligible' ? {disabledModel: 'anthropic:claude-sonnet-5-5'} : {expectedCalls: 3})});
    assert.equal(result.result.accepted, true, 'the other valid original judge is preserved');
    if (result.result.accepted) {
      assert.equal(result.result.decisionProviderName, 'openai');
      assert.equal(result.result.ranking.some(row => row.modelId === 'claude-sonnet-5-5'), false,
        `${fault} cannot be repaired by borrowing current or foreign evidence`);
    }
    assert.equal(result.logged.find(row => row.label === '[RoutingJudges] decision')!.data.validJudges, 1);
  }
});

test('saved feedback keeps exact original source IDs and outcomes instead of fresh praise from maintenance', async t => {
  const original = structuredClone(captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!);
  const matrix = original.matrix as unknown as RoutingCapabilityMatrix;
  const event = {source: 'message_reaction', source_id: 'synthetic-original-criticism', request_id: 'original-task',
    observed_at: '2026-12-03T12:00:00Z', source_intent: 'general-text', task_excerpt: 'Provide an exact schedule with an optimality proof.',
    outcome: 'negative', confidence: 'explicit', dimension: 'reasoning_depth'};
  const observed = {feedback: {positive: 0, negative: 0, ambiguous: 0, events: [], potentially_comparable: [event]}};
  matrix.observed ??= [];
  const row = matrix.rows.find(row => row[1] === 'claude-sonnet-5-5')!;
  row[matrix.columns.indexOf('observed_index')] = matrix.observed.push(observed) - 1;
  const output = parsedPublic(original.judgments.find(judge => judge.provider === 'anthropic')!.publicText!);
  output.selection_justification = 'The user criticized this model on a comparable proof task; present task fit remains an uncertain inference.';
  Object.assign(output.quality_qualification as Record<string, unknown>, {
    evidence_basis_kind: 'attributed_feedback', evidence_basis: 'Negative user feedback synthetic-original-criticism.',
    feedback_comparability: [{source_id: event.source_id, task_similarity: 'Both tasks require an exact schedule with an optimality proof.'}],
  });
  original.judgments.find(judge => judge.provider === 'anthropic')!.publicText = JSON.stringify(output);
  const saved = savedJudges(original);
  const current = structuredClone(original);
  (current.matrix as unknown as RoutingCapabilityMatrix).observed = [];
  const currentRow = current.matrix.rows.find(row => row[1] === 'claude-sonnet-5-5')! as unknown[];
  currentRow[matrix.columns.indexOf('observed_index')] = '-';
  const result = await replay(t, current, {saved});
  assert.equal(result.result.accepted, true, 'the old source-bound criticism remains available to the original judgment');
  const decision = result.logged.find(row => row.label === '[RoutingJudges] decision')!.data;
  assert.equal(decision.validJudges, 2, 'criticism does not invalidate an otherwise grounded original judgment');
  assert.equal(decision.selected, 'openai:gpt-5-2025-08-07',
    'retained original criticism moves selection away from the otherwise winning criticized model');
  assert.equal(decision.qualityEvidence, 0, 'the independent winner has no manufactured positive feedback');
  const praise = {...event, source_id: 'synthetic-new-praise', outcome: 'positive'};
  Object.assign(output.quality_qualification as Record<string, unknown>, {
    evidence_basis: 'Positive user feedback synthetic-new-praise.',
    feedback_comparability: [{source_id: praise.source_id, task_similarity: 'Same proof requirement.'}],
  });
  output.selection_justification = 'The user praised this model.';
  current.judgments.find(judge => judge.provider === 'anthropic')!.publicText = JSON.stringify(output);
  const falsePraise = await replay(t, current, {saved, requestEvidence: {overhead: {}, candidates: {
    'anthropic:claude-sonnet-5-5': {quality: {status: 'controlled newer fixture', observations: [],
      feedback: {positive: 1, negative: 0, ambiguous: 0, evidence: [praise], uncertainty: 'Task-scoped fixture only.'}}, economics: {}},
  }}});
  assert.equal(falsePraise.result.accepted, true, 'the independent original OpenAI judgment survives');
  if (falsePraise.result.accepted) {
    assert.equal(falsePraise.result.decisionProviderName, 'openai');
    assert.equal(falsePraise.result.ranking.some(row => row.modelId === 'claude-sonnet-5-5'), false,
      'newly maintained praise cannot support an older judgment that never received it');
  }
  assert.equal(falsePraise.logged.find(row => row.label === '[RoutingJudges] decision')!.data.validJudges, 1);
});

test('Dec4 reasoning: a correct priced model comparison survives an unpriced family-prefix collision', async t => {
  const fixture = captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!;
  const matrix = fixture.matrix as unknown as RoutingCapabilityMatrix;
  const valid = fixture.judgments.find(judge => judge.provider === 'anthropic')!;
  assert.deepEqual(issues(matrix, parsedPublic(valid.publicText!)), []);
  const unpriced = fixture.judgments.find(judge => judge.provider === 'google')!;
  assert.ok(issues(matrix, parsedPublic(unpriced.publicText!)).some(issue => issue.code === 'missing_tariff'));
  const { result, logged } = await replay(t, fixture);
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.decisionProviderName, valid.provider, 'the original supported judgment is admitted without another judge call');
  assert.deepEqual(result.selected, { providerName: 'anthropic', modelId: 'claude-sonnet-5-5' });
  assert.ok(result.qualifiedAlternatives?.some(alternative => alternative.modelId === 'claude-opus-5-5'));
  assert.equal(logged.find(entry => entry.label === '[RoutingJudges] decision')!.data.validJudges, 2,
    'the recoverable whitespace-only quote is admitted; invalid intent and missing-tariff assertions remain rejected');
});

test('consolidated admission trusts the exact supplied tariff row rather than a different static price snapshot', async t => {
  const fixture = structuredClone(captured.cases.find(fixture => fixture.label === 'Dec4-reasoning-resource-schedule')!);
  const model = 'gemini-4-argon';
  assert.equal(getModelPrice('google', model), undefined, 'this controlled model has no tariff in the static fallback');
  const row = fixture.matrix.rows.find(row => fixture.matrix.providers[Number(row[0])] === 'google' && row[1] === model)!;
  // Synthetic pricing fixture, not a production catalog claim.
  (row as unknown[])[3] = [500, 1500];
  const original = parsedPublic(fixture.judgments.find(judge => judge.provider === 'anthropic')!.publicText!);
  const output = { understanding: original.understanding, selected: { provider: 'google', model },
    selection_justification: 'The supplied capabilities fit the requested proof; task performance remains unverified.',
    alternatives: [{ provider: 'anthropic', model: 'claude-sonnet-5-5', why_not_selected: 'Higher listed tariffs for an uncertain quality difference.',
      quality_qualified: true, qualification_reason: 'Plausibly meets the same proof requirements; comparative outcomes are unknown.' }],
    quality_qualification: { required_quality: 'Correct schedule with a lower-bound proof.', selected_fit: 'Supported reasoning capabilities; uncertain comparative outcomes.',
      evidence_basis_kind: 'reasoned_inference', evidence_basis: 'Inference from supplied capabilities without verified task outcomes.',
      comparative_uncertainty: 'Task outcomes are unmeasured.', cost_after_qualification: 'The selected model has lower listed tariffs than claude-sonnet-5-5.' } };
  for (const judge of fixture.judgments) judge.publicText = JSON.stringify(output);
  const { result, logged } = await replay(t, fixture);
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.deepEqual(result.selected, { providerName: 'google', modelId: model });
  assert.equal(logged.find(entry => entry.label === '[RoutingJudges] decision')!.data.validJudges, 4);
});

test("new conversation qualification binds exact measured cells without inventing equivalence",()=>{
  const matrix=syntheticMatrix();
  matrix.ratingColumns=[["conversational_intelligence","Scoped review","Nine actual replies","low"],["contextual_continuity","Scoped review","Nine actual replies","low"]];
  matrix.rows=[[0,"fixture-alpha",0,[200,1250],[["-","-"],0]],[1,"fixture-beta",0,[2000,10000],[[9,8],0]]];
  const eligible=new Set(["openai:fixture-alpha","anthropic:fixture-beta"]);
  assert.deepEqual(conversationRatingRows(matrix).flatMap(r=>r.ratings.map(c=>c.value)),[9,8]);
  const known={selected:{provider:"anthropic",model:"fixture-beta"},selection_justification:"Strong evidence for continuity.",alternatives:[{provider:"openai",model:"fixture-alpha",quality_qualified:false,why_not_selected:"Conversational outcomes unknown.",qualification_reason:"No measured comparable quality."}],quality_qualification:{selected_fit:"Relevant reviewed conversation evidence.",evidence_basis:"Reviewed replies.",comparative_uncertainty:"Unverified on this exact turn.",cost_after_qualification:"not_used",material_dimensions:["conversational_intelligence","contextual_continuity"],rating_evidence:[{provider:"anthropic",model:"fixture-beta",column:0,value:9},{provider:"anthropic",model:"fixture-beta",column:1,value:8}]}};
  const accepted=validateConversationQualification(matrix,known,eligible,"best_value");assert.ok(accepted.ok);assert.equal(accepted.references.length,2);
  const invented=structuredClone(known);invented.quality_qualification.rating_evidence[1].value=10;
  assert.equal(validateConversationQualification(matrix,invented,eligible,"best_value").reason,"unsupported_or_duplicate_rating_reference");
  const ignored=structuredClone(known);ignored.quality_qualification.rating_evidence=[];
  assert.equal(validateConversationQualification(matrix,ignored,eligible,"best_value").reason,"selected_measured_evidence_omitted");
  const cost=structuredClone(known);cost.selection_justification="Lowest cost among qualified options.";
  assert.equal(validateConversationQualification(matrix,cost,eligible,"best_value").reason,"price_claim_outside_qualified_cost_field");
  const unknown={...known,selected:{provider:"openai",model:"fixture-alpha"},alternatives:[{provider:"anthropic",model:"fixture-beta",quality_qualified:true,why_not_selected:"Observed results may not match this exact request.",qualification_reason:"Relevant measured quality."}],quality_qualification:{...known.quality_qualification,rating_evidence:[] as typeof known.quality_qualification.rating_evidence}};
  assert.equal(validateConversationQualification(matrix,unknown,eligible,"best_value").reason,"measured_comparator_omitted");
  unknown.quality_qualification.rating_evidence=known.quality_qualification.rating_evidence;
  assert.ok(validateConversationQualification(matrix,unknown,eligible,"best_value").ok,"uncertainty is not a model exclusion");
  unknown.quality_qualification.cost_after_qualification="compared";
  assert.equal(validateConversationQualification(matrix,unknown,eligible,"best_value").reason,"unmeasured_material_cost_tradeoff");
  matrix.rows[0][4]=[[8,8],0];
  unknown.quality_qualification.rating_evidence=[...known.quality_qualification.rating_evidence,{provider:"openai",model:"fixture-alpha",column:0,value:8},{provider:"openai",model:"fixture-alpha",column:1,value:8}];
  assert.ok(validateConversationQualification(matrix,unknown,eligible,"best_value").ok);
  assert.equal(validateConversationQualification(matrix,unknown,eligible,"best_answer").reason,"invalid_cost_qualification_state");
});

// Synthetic recovery output is separate from the immutable captured judgments.
// No provider network or paid request is allowed by replay().
test('new durable routing uses one distinct eligible judge when all original returned decisions fail', async t => {
  const fixture = structuredClone(captured.cases.find(f=>f.label==='Dec4-reasoning-resource-schedule')!);
  const recoveryText = fixture.judgments.find(j=>j.provider==='anthropic')!.publicText!;
  for (const judge of fixture.judgments) judge.publicText = '{}';
  const {result,calls,logged} = await replay(t,fixture,{reliable:true,recoveryText,expectedCalls:5});
  assert.equal(result.accepted,true);
  assert.equal(calls.filter(c=>c.activity==='control_plane_routing-rerank_recovery').length,1);
  assert.equal(calls[4].model,'gpt-5.4-mini');
  assert.equal(logged.find(row=>row.label==='[RoutingJudges] decision')?.data.recoveryJudgeUsed,true);
  if(result.accepted) assert.equal(result.selected.modelId,'claude-sonnet-5-5');
});
test('recovery rejection fails closed with no arbitrary default or additional retransmission', async t => {
  const fixture = structuredClone(captured.cases.find(f=>f.label==='Dec4-reasoning-resource-schedule')!);
  for (const judge of fixture.judgments) judge.publicText = '{}';
  const {result,calls} = await replay(t,fixture,{reliable:true,recoveryText:'{}',expectedCalls:5});
  assert.equal(result.accepted,false);
  assert.equal(calls.filter(c=>c.activity==='control_plane_routing-rerank_recovery').length,1);
});


// Dec13 minimized regression from actual five retrieved judgments. The full
// 119-row source matrix is not embedded; actual compared rating values and
// rejection-bearing clauses are preserved. All transmissions are mocked.
const incidentFixture = () => {
  const raw = structuredClone(incidentDec13);
  const recovery = raw.judgments.pop()!;
  return {fixture: raw as unknown as CapturedCase, recovery};
};

test('Dec13 minimized incident reproduces all five original v5 rejections', async t => {
  const {fixture,recovery} = incidentFixture();
  const {result,calls,logged} = await replay(t,fixture,{reliable:true,
    recoveryText:recovery.publicText,recoveryModel:recovery.model,recoveryProvider:'google',expectedCalls:5});
  assert.equal(result.accepted,false);
  assert.equal(calls.filter(c=>c.activity==='control_plane_routing-rerank_recovery').length,1);
  assert.equal(logged.find(r=>r.label==='[RoutingJudges] decision')?.data.validJudges,0);
});

test('Dec13 grounded Haiku choice survives coordinated absence; false evidence stays rejected', async t => {
  const {fixture,recovery}=incidentFixture();
  const {result,logged,calls}=await replay(t,fixture,{reliable:true,sourceGrounded:true,
    recoveryText:recovery.publicText,recoveryModel:recovery.model,recoveryProvider:'google',expectedCalls:4});
  assert.ok(result.accepted);
  assert.deepEqual(result.selected,{providerName:'anthropic',modelId:'claude-sonnet-5-5'});
  assert.equal(result.decisionProviderName,'anthropic');
  const decision=logged.find(r=>r.label==='[RoutingJudges] decision')?.data;
  assert.equal(decision?.validJudges,1);
  assert.equal(decision?.groundedRatingCount,2);
  assert.equal(calls.filter(c=>c.activity==='control_plane_routing-rerank_recovery').length,0);
  const rejected=logged.filter(r=>r.label==='[RoutingJudges] rejected_decision_contract');
  assert.ok(rejected.some(r=>r.data.reason==='missing_attributed_feedback_source_id'));
  assert.ok(rejected.some(r=>r.data.reason==='missing_verified_comparable_outcome_id'));
  assert.ok(rejected.some(r=>String(r.data.reason).includes('missing_rating:openai:gpt-5.4-nano')));
});

test('Dec13 recovery gets actual rejection guidance and can admit the captured grounded choice', async t => {
  const {fixture,recovery}=incidentFixture();
  fixture.judgments.find(j=>j.provider==='anthropic')!.publicText='{}';
  const {result,calls,logged}=await replay(t,fixture,{reliable:true,sourceGrounded:true,
    recoveryText:recovery.publicText,recoveryModel:recovery.model,recoveryProvider:'google',expectedCalls:5});
  assert.ok(result.accepted);
  assert.deepEqual(result.selected,{providerName:'anthropic',modelId:'claude-sonnet-5-5'});
  const rec=calls.find(c=>c.activity==='control_plane_routing-rerank_recovery')!;
  assert.ok(rec);
  assert.match(rec.input,/VALIDATION FEEDBACK:/);
  assert.match(rec.input,/missing_attributed_feedback_source_id/);
  assert.match(rec.input,/missing_verified_comparable_outcome_id/);
  assert.equal(logged.find(r=>r.label==='[RoutingJudges] decision')?.data.groundedRatingCount,3);
});

test('reviewed_rating is a scoped cell-based basis, never a substitute for a missing event', async t => {
  const {fixture}=incidentFixture();
  const original=fixture.judgments.find(j=>j.provider==='anthropic')!;
  const parsed=parsedPublic(original.publicText!);
  const q=parsed.quality_qualification as Record<string,unknown>;
  q.evidence_basis_kind='reviewed_rating';
  q.evidence_basis='Selected model rubric cells, without verified outcomes on comparable tasks.';
  for (const j of fixture.judgments) j.publicText='{}';
  original.publicText=JSON.stringify(parsed);
  const {result,logged}=await replay(t,fixture,{reliable:true,sourceGrounded:true,expectedCalls:4});
  assert.ok(result.accepted);
  assert.equal(logged.find(r=>r.label==='[RoutingJudges] decision')?.data.groundedRatingCount,2);
});

test('measured ratings cannot substitute for verified task outcomes under a different label', async t => {
  const {fixture}=incidentFixture();
  const original=fixture.judgments.find(j=>j.provider==='anthropic')!;
  const parsed=parsedPublic(original.publicText!);
  const q=parsed.quality_qualification as Record<string,unknown>;
  q.evidence_basis_kind='reviewed_rating';
  q.evidence_basis='The chosen model achieved verified successful outcomes on comparable tasks.';
  for (const j of fixture.judgments) j.publicText='{}';
  original.publicText=JSON.stringify(parsed);
  const {result,logged}=await replay(t,fixture,{reliable:true,sourceGrounded:true,expectedCalls:4});
  assert.equal(result.accepted,false);
  assert.ok(logged.some(row=>row.label==='[RoutingJudges] rejected_decision_contract' &&
    row.data.reason==='outcome_claim_requires_verified_outcome'));
});

test('reviewed_rating cannot launder a fabricated cell', async t => {
  const {fixture}=incidentFixture();
  const original=fixture.judgments.find(j=>j.provider==='anthropic')!;
  const parsed=parsedPublic(original.publicText!);
  const q=parsed.quality_qualification as Record<string,unknown>;
  q.evidence_basis_kind='reviewed_rating';
  (q.rating_evidence as Array<Record<string,unknown>>)[0].value=10;
  for (const j of fixture.judgments) j.publicText='{}';
  original.publicText=JSON.stringify(parsed);
  const {result}=await replay(t,fixture,{reliable:true,sourceGrounded:true,expectedCalls:4});
  assert.equal(result.accepted,false);
});

test('Dec13 recovery distinguishes absent ratings before a list from unsupported scores', () => {
  const matrix = incidentDec13.matrix as unknown as RoutingCapabilityMatrix;
  const legacy = routingJudgmentFactValidator(matrix), validate = routingJudgmentFactValidator(matrix, true);
  const vote = (why_not_selected: string) => ({
    selected: {provider: 'anthropic', model: 'claude-sonnet-5-5'},
    alternatives: [{provider: 'openai', model: 'gpt-5.4-nano-2026-03-17', why_not_selected}],
  });
  const observed = 'Lacks measured ratings on conversational intelligence and continuity for this actor.';
  assert.ok(legacy(vote(observed)).some(issue => issue.code === 'missing_rating'));
  for (const text of [observed, 'Lacks reviewed measured ratings on conversational intelligence.', 'No measured scores for conversational intelligence and contextual continuity.',
    'Lacks measured ratings on conversational intelligence, contextual continuity, and empathy.']) {
    assert.deepEqual(validate(vote(text)), [], text);
  }
  for (const text of ['Has measured ratings on conversational intelligence.',
    'Has weaker ratings on conversational intelligence.', 'Lacks measured ratings on conversational intelligence (7).',
    'Lacks measured ratings on conversational intelligence, and has a weaker contextual continuity score.']) {
    assert.ok(validate(vote(text)).some(issue => issue.code === 'missing_rating'), text);
  }
  assert.deepEqual(validate(vote('Lacks measured ratings on conversational intelligence, but gpt-5.4-nano has a contextual continuity score of 8.')),
    [{code: 'missing_rating', model: 'openai:gpt-5.4-nano', dimension: 'contextual_continuity'}]);
});

test('coordinated absence does not hide affirmative or numeric unsupported claims',()=>{
  const matrix=incidentDec13.matrix as unknown as RoutingCapabilityMatrix;
  const {fixture,recovery}=incidentFixture();
  const haiku=parsedPublic(fixture.judgments.find(j=>j.provider==='anthropic')!.publicText!);
  const actualRecovery=parsedPublic(recovery.publicText);
  const old=routingJudgmentFactValidator(matrix), corrected=routingJudgmentFactValidator(matrix,true);
  assert.ok(old(haiku).some(i=>i.code==='missing_rating'&&i.dimension==='contextual_continuity'));
  assert.ok(old(actualRecovery).some(i=>i.code==='missing_rating'&&i.dimension==='emotional_intelligence'));
  assert.deepEqual(corrected(haiku),[]);
  assert.deepEqual(corrected(actualRecovery),[]);
  const alt=(haiku.alternatives as Array<Record<string,unknown>>)[0];
  for(const statement of [
    'Compared with claude-sonnet-5-5, this model is less suitable, and has lower conversational intelligence ratings.',
    'Unlike claude-sonnet-5-5, it lacks any relevant sample, and its contextual continuity score is 8.',
    'No measured contextual continuity score 8.',
    'No conversational intelligence ratings, contextual continuity score 6.',
    'Lacks measured conversational intelligence, contextual continuity, and emotional intelligence scores; instruction_following score 7.',
    'No conversational intelligence ratings, but contextual continuity rating 6.',
    'No measured conversational intelligence ratings, and contextual continuity rating 6.'
  ]){
    alt.why_not_selected=statement;
    assert.ok(corrected(haiku).some(i=>i.code==='missing_rating'),statement);
  }
});

// Minimized shapes from the second Dec 13 incident. Use the same measured
// cells in the existing fixture without storing a second private chat.
test('v7 checks named, supplemental and duplicate references against the same matrix', () => {
  const matrix = structuredClone(incidentDec13.matrix) as unknown as RoutingCapabilityMatrix;
  const selected = {provider:'anthropic', model:'claude-sonnet-5-5'};
  const eligible = new Set([selected.provider + ':' + selected.model]);
  const named = {...selected, column:'conversational_intelligence', value:9};
  const indexed = {...selected, column:0, value:9};
  const extra = {...selected, column:5, value:8};
  const validate = (rating_evidence: unknown[], typed = true, cost = 'not_used') =>
    validateConversationQualification(matrix, { selected, quality_qualification: {
      material_dimensions:['conversational_intelligence'], rating_evidence,
      cost_after_qualification:cost,
    } }, eligible, 'best_value', typed);
  assert.equal(validate([named], false).ok, false);
  assert.equal(validate([indexed, extra], false).ok, false);
  assert.deepEqual(validate([named, extra]).references, [indexed]);
  assert.equal(validate([extra]).reason, 'selected_measured_evidence_omitted');
  for (const refs of [[named, indexed], [indexed, {...extra, value:9}], [{...named, value:7}],
    [{...named, model:'other'}], [{...named, column:'0'}], [{...indexed, dimension:'emotional_intelligence'}], [indexed, {...extra, column:3, value:10}]]) {
    assert.equal(validate(refs).ok, false);
  }
  assert.equal(validate([indexed, extra], true, 'compared').reason, 'unsupported_or_duplicate_rating_reference');
  matrix.ratingColumns!.push(matrix.ratingColumns![0]);
  const row = matrix.rows.find(r => r[1] === selected.model)!;
  (row[4] as number[][])[0].push(4);
  assert.equal(validate([named]).ok, false, 'a score cannot resolve an ambiguous column name');
});

for (const variant of ['exact', 'altered', 'invented', 'event', 'extra-field', 'legacy'] as const)
test('v7 reviewed basis repeated as cells, ' + variant, async t => {
  const {fixture} = incidentFixture();
  const winner = fixture.judgments.find(j => j.provider === 'anthropic')!;
  const parsed = parsedPublic(winner.publicText!);
  const q = parsed.quality_qualification as Record<string, unknown>;
  q.evidence_basis_kind = variant === 'event' ? 'attributed_feedback' : 'reviewed_rating';
  const refs = q.rating_evidence as Array<Record<string, unknown>>;
  if (variant === 'invented') refs[0].value = 3;
  const basis = structuredClone(refs);
  if (variant === 'altered') basis[0].value = 5;
  if (variant === 'extra-field') basis[0].claim = 'verified success';
  q.evidence_basis = basis;
  for (const j of fixture.judgments) j.publicText = j === winner ? JSON.stringify(parsed) : '{}';
  const {result, logged} = await replay(t,fixture,{reliable:true,sourceGrounded:true,typed:variant !== 'legacy'});
  assert.equal(result.accepted, variant === 'exact');
  if (variant === 'exact') assert.equal(logged.find(r => r.label === '[RoutingJudges] decision')?.data.groundedRatingCount, 2);
});

test('v7 admits the recovered missing-measurement statement after four invalid decisions', async t => {
  const {fixture, recovery} = incidentFixture();
  for (const judge of fixture.judgments) judge.publicText = '{}';
  const vote = parsedPublic(recovery.publicText);
  (vote.alternatives as Array<Record<string,unknown>>)[0].why_not_selected =
    'Lacks measured ratings on conversational intelligence and continuity for this actor.';
  const {result,calls} = await replay(t,fixture,{reliable:true,sourceGrounded:true,typed:true,
    recoveryText:JSON.stringify(vote), recoveryModel:recovery.model, recoveryProvider:'google',expectedCalls:5});
  assert.ok(result.accepted);
  assert.match(calls[4].input, /Keep evidence_basis a string/);
  assert.match(calls[4].input, /For deliverables do not use reviewed_rating/);
});

test('v7 rejects array labels that coerce to a provenance kind and bypass event checks', async t => {
  const {fixture} = incidentFixture();
  const original = parsedPublic(fixture.judgments.find(j => j.provider === 'anthropic')!.publicText!);
  const q = original.quality_qualification as Record<string,unknown>;
  for (const [i, judge] of fixture.judgments.entries()) {
    q.evidence_basis_kind = [['verified_outcome'], ['attributed_feedback'], ['reasoned_inference'], ['documented_capability']][i];
    judge.publicText = JSON.stringify(original);
  }
  const {result, logged} = await replay(t, fixture, {reliable:true,sourceGrounded:true,typed:true});
  assert.equal(result.accepted, false);
  assert.equal(logged.filter(r => r.label === '[RoutingJudges] rejected_decision_contract' &&
    r.data.reason === 'unsupported_evidence_basis').length, 4);
});

test('metric-first absence is scoped to its dimension and cannot excuse an unsupported assertion',()=>{
  const matrix=syntheticMatrix(), check=routingJudgmentFactValidator(matrix,true);
  const absent='Lacks measured ratings on conversational intelligence and continuity for this actor.';
  assert.equal(issues(matrix,judgment(absent))[0]?.code,'missing_rating');
  assert.deepEqual(check(judgment(absent)),[]);
  assert.deepEqual(check(judgment('No verified scores for conversational intelligence and contextual continuity.')),[]);
  for(const claim of [
    'Measured ratings on conversational intelligence are excellent.',
    'Lacks measured ratings on conversational intelligence 9.',
    'No measured scores for conversational intelligence = 8.',
    'No measured ratings on conversational intelligence; emotional intelligence score 9.',
    'Lacks measured ratings on conversational intelligence but has contextual continuity ratings.',
    'No measured ratings on conversational intelligence and a high score for contextual continuity.',
    'Lacks some samples. Ratings on conversational intelligence are superior.',
  ]) assert.equal(check(judgment(claim))[0]?.code,'missing_rating',claim);
});

test('v10 scopes direct evidence absence to one dimension without changing saved decisions', () => {
  const matrix = syntheticMatrix();
  const check = routingJudgmentFactValidator(matrix, true, true);
  const denial = 'Though task-capable, lacks direct conversational ratings evidence for this short, recall-based conversational response';
  assert.equal(routingJudgmentFactValidator(matrix, true)(judgment(denial))[0]?.code, 'missing_rating');
  assert.deepEqual(check(judgment(denial)), []);
  assert.deepEqual(check(judgment('This candidate lacks direct emotional intelligence rating evidence.')), []);
  for (const claim of [
    'Has direct conversational ratings evidence for this task.',
    'Never lacks direct conversational ratings evidence for this task.',
    'Lacks direct conversational rating 9.',
    'Lacks direct conversational ratings evidence of 9/10.',
    'Lacks direct conversational ratings evidence, 9/10.',
    'Lacks direct conversational ratings evidence, emotional intelligence score 9.',
    'Lacks direct conversational ratings evidence but has superior conversational ratings.',
    denial + '. The conversational intelligence score is 8.',
  ]) assert.equal(check(judgment(claim))[0]?.code, 'missing_rating', claim);
});

test('v11 checks both sides of a denial about independently reviewed ratings', () => {
  const matrix = syntheticMatrix();
  matrix.ratingColumns = [['conversational_intelligence','review','Synthetic conversation','high'],
    ['emotional_intelligence','review','Synthetic conversation','high']];
  matrix.rows[0][4] = [[9,9],0];
  matrix.rows[1][4] = '-';
  const legacy = routingJudgmentFactValidator(matrix,true,true);
  const check = routingJudgmentFactValidator(matrix,true,true,true);
  const refs = ['openai:fixture-alpha@0=9','openai:fixture-alpha@1=9'];
  const make = (reason:string, ratings=refs, qualified=false) => {
    const vote = judgment(reason);
    vote.alternatives[0].quality_qualified = qualified;
    vote.alternatives[0].qualification_reason = 'No measured evidence is supplied for the material conversational dimensions.';
    return {...vote,quality_qualification:{...vote.quality_qualification,rating_evidence:ratings}};
  };
  const contrast = 'It lacks the explicit high review ratings on conversational and emotional intelligence that the selected model demonstrates.';
  const absence = 'It lacks independently reviewed conversational intelligence and emotional intelligence ratings for short, context-sensitive conversational tasks in this context.';
  for (const text of [contrast,absence]) {
    assert.equal(legacy(make(text)).length,2);
    assert.deepEqual(check(make(text)),[]);
    assert.ok(check(make(text,refs,true)).length);
    assert.ok(check(make(text.replace('lacks','has'))).length);
    for (const denial of ['never lacks','never really lacks','does not actually lack',"doesn't lack"])
      assert.ok(check(make(text.replace('lacks', denial))).length, denial);
    assert.ok(check(make(text + ' Emotional intelligence score 9.')).length);
    assert.ok(check(make(text.replace('ratings','ratings 9/10'))).length);
  }
  assert.equal(check(make(contrast,refs.slice(0,1)))[0]?.dimension,'emotional_intelligence');
  assert.equal(check(make(contrast,['openai:fixture-alpha@0=8',refs[1]]))[0]?.dimension,'conversational_intelligence');
  assert.ok(check(make(contrast.replace('the selected model','another model'))).length);
  assert.ok(check(make(absence.replace('lacks','has lower'))).length);
  for (const tail of ['and is therefore inferior', 'so it ranks lower', ', proving its inferiority'])
    assert.ok(check(make(absence.slice(0,-1) + ' ' + tail)).length);
  matrix.rows[0][4] = [[1,2],0];
  const low = routingJudgmentFactValidator(matrix,true,true,true);
  assert.equal(low(make(contrast,['openai:fixture-alpha@0=1','openai:fixture-alpha@1=2'])).length,2);
});

test('compact recovery cites exact measured cells while preserving the full decision input',async t=>{
  const {fixture,recovery}=incidentFixture();
  for(const lane of fixture.judgments) lane.publicText='{}';
  const valid=parsedPublic(recovery.publicText);
  const q=valid.quality_qualification as Record<string,unknown>;
  q.rating_evidence=['anthropic:claude-sonnet-5-5@0=9','anthropic:claude-sonnet-5-5@2=8','anthropic:claude-sonnet-5-5@8=9'];
  const {result,logged,calls}=await replay(t,fixture,{reliable:true,sourceGrounded:true,typed:true,expectedCalls:5,
    recoveryText:JSON.stringify(valid),recoveryModel:recovery.model,recoveryProvider:'google'});
  assert.equal(result.accepted,true);
  assert.equal(logged.find(r=>r.label==='[RoutingJudges] decision')?.data.groundedRatingCount,3);
  const request=calls.at(-1)!;
  const payload=(s:string)=>JSON.parse(s.slice(s.lastIndexOf('\n\n')+2));
  assert.deepEqual(payload(request.input),payload(calls[0].input));
  assert.match(request.input,/VALIDATION FEEDBACK:/);
  for(const call of calls){
    const instructions=call.input.slice(0,call.input.lastIndexOf('\n\n'));
    assert.match(instructions,/cost_after_qualification=not_used/);
    assert.doesNotMatch(instructions,/explicitly state that cost was not used|threshold before price/);
  }
  const matrix=fixture.matrix as unknown as RoutingCapabilityMatrix;
  const eligible=new Set(matrix.rows.map(row=>matrix.providers[Number(row[0])]+':'+row[1]));
  for(const statement of ['Task fit with cost not used.','Good fit without unnecessary overhead.','A cheaper alternative.']){
    assert.equal(validateConversationQualification(matrix,{...valid,selection_justification:statement},eligible,'best_value',true).reason,
      'price_claim_outside_qualified_cost_field');
  }
  assert.ok(request.input.length<calls[0].input.length);
  assert.match(request.input,/anthropic:claude-sonnet-5-5@8=9/);
});

test('a missing comparator, altered cell or duplicate citation stays invalid',()=>{
  const {fixture,recovery}=incidentFixture();
  const matrix=fixture.matrix as unknown as RoutingCapabilityMatrix;
  const eligible=new Set(matrix.rows.map(row=>matrix.providers[Number(row[0])]+':'+row[1]));
  const parsed=parsedPublic(recovery.publicText);
  const q=parsed.quality_qualification as Record<string,unknown>;
  const ref='anthropic:claude-sonnet-5-5@0=9';
  for(const citations of [[],[ref.replace('9','8')],[ref.replace('anthropic','openai')],[ref,ref],[ref,{provider:'anthropic',model:'claude-sonnet-5-5',column:0,value:9}]]){
    q.rating_evidence=citations;
    assert.equal(validateConversationQualification(matrix,parsed,eligible,'best_value',true).ok,false);
  }
  q.rating_evidence=[ref];
  assert.equal(validateConversationQualification(matrix,parsed,eligible,'best_value').ok,false);
  assert.equal(validateConversationQualification(matrix,parsed,eligible,'best_value',true).ok,true);
  const alternative=(parsed.alternatives as Array<Record<string,unknown>>)[0];
  const selected=parsed.selected;
  parsed.selected={provider:alternative.provider,model:alternative.model};
  parsed.alternatives=[selected];q.rating_evidence=[];
  assert.equal(validateConversationQualification(matrix,parsed,eligible,'best_value',true).reason,'measured_comparator_omitted');
});

test('a terminal recovery output limit identifies model selection without asking the user to shorten the question',async t=>{
  const {fixture,recovery}=incidentFixture();
  for(const lane of fixture.judgments) lane.publicText='{}';
  await assert.rejects(replay(t,fixture,{reliable:true,sourceGrounded:true,typed:true,expectedCalls:5,recoveryText:'{}',
    recoveryModel:recovery.model,recoveryProvider:'google',
    recoveryFailure:new ProviderResponseError('Please narrow the request.',false,'OUTPUT_LIMIT')}),
    (e:unknown)=>e instanceof ProviderResponseError && e.code==='OUTPUT_LIMIT' && !e.retryable &&
      /recovery judge/.test(e.message) && !/narrow/.test(e.message));
});

// Minimize the Dec 16 failures onto the earlier public matrix. Neither chat
// text nor private provider receipts are repository fixtures.
const v8 = {reliable:true, sourceGrounded:true, typed:true, v8:true};
test('v8 scopes negation to a single claim and rejects stale quotes and invented comparisons',async t=>{
  const {fixture,recovery}=incidentFixture();
  const denial='Uncertain inference from retrospective, selection-biased, low-confidence current-owner ratings; not a verified outcome for this specific turn.';
  for (const [i,lane] of fixture.judgments.entries()) {
    const vote=JSON.parse(recovery.publicText);
    vote.quality_qualification.evidence_basis=denial;
    if(i===1) vote.quality_qualification.evidence_basis+=' There is a verified comparable outcome.';
    if(i===2) vote.understanding.objective_evidence=['yesterday'];
    if(i===3) vote.alternatives[0].why_not_selected='Lower demonstrated ratings in conversational and emotional intelligence.';
    lane.publicText=JSON.stringify(vote);
  }
  const {result,logged,calls}=await replay(t,fixture,v8);
  assert.ok(result.accepted);
  const summary=logged.find(e=>e.label==='[RoutingJudges] completed')!.data;
  assert.equal(summary.valid,1);
  assert.equal(summary.rejected,3);
  assert.equal(summary.contractRejected,3);
  assert.equal(summary.originalLaneErrors,0);
  const reasons=logged.filter(r=>r.label==='[RoutingJudges] rejected_decision_contract').map(r=>String(r.data.reason));
  assert.ok(reasons.includes('quote_outside_current_prompt'));
  assert.ok(reasons.includes('outcome_claim_requires_verified_outcome'));
  assert.ok(reasons.some(r=>r.includes('missing_rating')));
  for(const {input} of calls){
    assert.equal(Object.keys(JSON.parse(input.slice(input.lastIndexOf('\n\n')+2))).at(-1),'prompt');
    assert.match(input,/Only prompt can supply objective_evidence/);
    assert.match(input,/EXHAUSTIVE list/);
    assert.match(input,/BOTH alternative explanations/);
  }
});

test('v8 recovery keeps the full input, validation feedback and same citation rules',async t=>{
  const {fixture,recovery}=incidentFixture();
  for(const lane of fixture.judgments){
    const vote=JSON.parse(recovery.publicText);
    vote.alternatives[0].why_not_selected='It is a higher-cost tier.';
    lane.publicText=JSON.stringify(vote);
  }
  const {result,logged,calls}=await replay(t,fixture,{...v8,expectedCalls:5,recoveryText:recovery.publicText,
    recoveryModel:recovery.model,recoveryProvider:'google'});
  assert.ok(result.accepted);
  assert.match(calls[4].input,/VALIDATION FEEDBACK: .*price_claim_outside_qualified_cost_field/);
  const data=(s:string)=>s.slice(s.lastIndexOf('\n\n')+2);
  assert.equal(data(calls[4].input),data(calls[0].input));
  assert.equal(logged.find(e=>e.label==='[RoutingJudges] completed')!.data.rejected,4);
});

// Contract acceptance with simulated outputs, independent of model-generation rates.
// Each row has four distinct votes. Negative controls are outside this denominator.
const qualificationCases: readonly [string, string, string, string?, string?][] = [
  ['Morning!', 'general-text', 'Greet briefly', 'conversational_intelligence'],
  ['Tomorrow.', 'general-text', 'Keep the proposed time', 'contextual_continuity', 'Today or tomorrow at noon?'],
  ['No, net.', 'general-text', 'Honor the correction', 'instruction_following', 'I used gross receipts.'],
  ['Less cheesy.', 'general-text', 'Keep the joke dry', 'creativity_humor', 'The previous joke relied on a pun.'],
  ['I’m exhausted. Just listen.', 'social-emotional', 'Acknowledge without advice', 'emotional_intelligence'],
  ['No pep talk, please.', 'social-emotional', 'Respect the boundary', 'emotional_intelligence'],
  ['Playful but respectful?', 'general-text', 'Respect the established tone', 'creativity_humor', 'We are planning a reunion.'],
  ['Sounds good.', 'general-text', 'Acknowledge without follow-ups', 'conversational_intelligence'],
  ['How many more 2.5-mile runs to reach 50 from 35?', 'general-text', 'Compute remaining runs'],
  ['Reconcile EBITDA to cash given inventory growth.', 'general-text', 'Preserve working capital signs'],
  ['Explain the January reversal of a December accrual.', 'general-text', 'Separate cutoff from settlement'],
  ['Trace a duplicate POST before editing.', 'technical-debugging', 'Check idempotency first'],
  ['Implement a stable sort by due date.', 'code-generation', 'Preserve ties'],
  ['Review the forecasting code and summarize risks for directors.', 'code-review', 'Explain logic errors plainly'],
  ['Rewrite just the first paragraph.', 'rewrite', 'Preserve the rest of the draft'],
  ['Without browsing, identify which assumption breaks the schedule.', 'general-text', 'Check dependencies'],
];

function qualificationFixture(index: number) {
  const [prompt, intent, goal, dimension, context] = qualificationCases[index];
  const matrix = syntheticMatrix();
  const measured = !!dimension && index !== 5;
  const compare = index === 7;
  const unmeasuredWinner = index === 2;
  matrix.providers.push('google');
  matrix.ratingColumns = dimension ? [[dimension, 'panel', 'Synthetic sample only', 'low']] : [];
  matrix.rows = [
    [0, 'fixture-alpha', 0, [200, 500], measured ? [[9], 0] : '-'],
    [1, 'fixture-beta', 0, [350, 900], measured ? [[8], 0] : '-'],
    [2, 'fixture-gamma', 0, '-', '-'],
  ];
  const names = [{provider:'openai',model:'fixture-alpha'}, {provider:'anthropic',model:'fixture-beta'},
    {provider:'google',model:'fixture-gamma'}];
  const fixture = structuredClone(captured.cases[0]);
  fixture.prompt = prompt;
  fixture.routingMode = compare || index % 2 === 0 ? 'best_value' : 'best_answer';
  fixture.matrix = matrix as unknown as CapturedCase['matrix'];
  // Hold vote texts fixed when testing a changed rating. Never derive citations
  // from the validator or the runtime matrix under test.
  const refs = ['openai:fixture-alpha@0=9','anthropic:fixture-beta@0=8'];
  const majority = unmeasuredWinner ? 2 : compare ? 0 : index % 2;
  for (const [lane, judge] of fixture.judgments.entries()) {
    const winner = lane === 2 && !compare ? (majority === 0 ? 1 : 0) : majority;
    const other = compare ? 1 : winner === 2 ? lane % 2 : lane === 2 ? 2 : 1 - winner;
    const reviewed = measured && winner !== 2;
    const rationale = ['Plausible fit', 'Primary requirement', 'Decision focus', 'Key task constraint'][lane];
    judge.publicText = JSON.stringify({
      understanding: {intent, complexity: dimension ? 'low' : 'high', response_purpose: dimension ? 'conversation' : 'deliverable',
        provider_refusal_risk: 'low', primary_objective: goal, objective_evidence: [prompt], context_influence: context ?? 'None',
        quality_requirements: goal, response_constraints: 'Use supplied information only', required_capabilities: ['text'],
        ...(intent === 'code-review' ? {secondary_intents:['rewrite'],secondary_objectives:['Write the summary']} : {})},
      selected: names[winner], selection_justification: rationale + ' — ' + goal,
      alternatives: [{...names[other], quality_qualified: compare,
        why_not_selected: compare ? 'Meets the same dialogue threshold.' : 'Uncertain ability to meet this requirement — ' + goal,
        qualification_reason: compare ? 'The same dimension was measured.' : dimension && (!measured || other === 2)
          ? 'No measured evidence is supplied for the material conversational dimensions' : 'Task-specific fit is unverified.'}],
      quality_qualification: {required_quality: goal, selected_fit: 'Plausible ability to address this objective — ' + goal,
        evidence_basis_kind: reviewed ? 'reviewed_rating' : 'reasoned_inference',
        evidence_basis: reviewed ? 'A scoped review, not a verified outcome.' : 'Inferred from text capability and task demands.',
        comparative_uncertainty: 'Unknown comparative outcomes.', cost_after_qualification: compare ? 'compared' : 'not_used',
        material_dimensions: dimension ? [dimension] : [],
        rating_evidence: measured ? [winner,other].filter(i => i !== 2).map(i => refs[i]) : []},
    });
  }
  return {fixture, matrix, expected: names[majority], context, intent, dimension};
}

for (const version of [8,9,10,11,12,13,14,15,16,17]) for (const [index, [prompt]] of qualificationCases.entries())
test('v' + version + ' four eligible judgments — ' + prompt, async t => {
  const {fixture, expected, context, intent, dimension} = qualificationFixture(index);
  assert.equal(new Set(fixture.judgments.map(j => j.publicText)).size, 4);
  if (version >= 9) for (const lane of fixture.judgments) {
    const {alternatives, ...vote} = JSON.parse(lane.publicText!);
    if (version >= 13) {
      vote.understanding.secondary_intents ??= [];
      vote.understanding.secondary_objectives ??= [];
      vote.quality_qualification.feedback_comparability ??= [];
      if (version >= 14) {
        const {evidence_basis_kind, material_dimensions, rating_evidence, ...quality} = vote.quality_qualification;
        const purpose = vote.understanding.response_purpose === 'conversation'
          ? {conversation:{evidence_basis_kind, material_dimensions, rating_evidence}} : {deliverable:evidence_basis_kind};
        vote.quality_qualification = {...quality,purpose};
        delete vote.understanding.response_purpose;
      }
    }
    lane.publicText = JSON.stringify({...vote, comparison: alternatives[0]});
  }
  const {result, logged} = await replay(t, fixture, {...v8, v9: version >= 9, v10: version >= 10, v11: version >= 11, v12: version >= 12, v13: version >= 13, v14: version >= 14, v15: version >= 15, v16: version >= 16, v17: version === 17, context});
  assert.equal(logged.find(e => e.label === '[RoutingJudges] completed')!.data.valid, 4);
  assert.ok(result.accepted);
  assert.equal(result.recoveryJudgeUsed, false);
  assert.deepEqual(result.selected, {providerName: expected.provider, modelId: expected.model});
  assert.equal(result.understanding?.intent, intent);
  assert.equal(result.understanding?.responsePurpose, dimension ? 'conversation' : 'deliverable');
  assert.deepEqual(result.understanding?.decisionEvidence?.objective_evidence, [prompt]);
});

test('v10 blocks invented evidence on deliverables, including claims labeled as inference', async t => {
  const {fixture} = qualificationFixture(9);
  for (const [i, lane] of fixture.judgments.entries()) {
    const {alternatives, ...vote} = JSON.parse(lane.publicText!);
    const q = vote.quality_qualification;
    if (i === 0) q.rating_evidence = ['madeup:model@0=8'];
    if (i === 1) q.rating_evidence = 'invalid';
    if (i === 2) q.evidence_basis = 'This model has verified outcomes.';
    if (i === 3) q.evidence_basis = 'Inferred from task requirements, without a verified outcome.';
    lane.publicText = JSON.stringify({...vote, comparison: alternatives[0]});
  }
  const {result, logged} = await replay(t, fixture, {...v8, v9:true, v10:true});
  assert.ok(result.accepted);
  const errors = logged.filter(e => e.label === '[RoutingJudges] rejected_decision_contract').map(e => e.data.reason);
  assert.equal(errors.filter(x => x === 'unexpected_deliverable_rating_evidence').length, 2);
  assert.ok(errors.includes('outcome_claim_requires_verified_outcome'));
  assert.equal(logged.find(e => e.label === '[RoutingJudges] completed')!.data.valid, 1);
});

test('v8 a stale rating invalidates the majority while the independently grounded vote survives', async t => {
  const {fixture, matrix} = qualificationFixture(0);
  matrix.rows[0][4] = [[3], 0];
  const {result, logged} = await replay(t, fixture, v8);
  assert.equal(logged.find(e => e.label === '[RoutingJudges] completed')!.data.valid, 1);
  assert.ok(result.accepted);
  assert.equal(result.selected.modelId, 'fixture-beta');
});

for (const version of [9,10,11,12,13,14,15,16]) test('v' + version + ' never manufactures a comparison or shields conflicting evidence during recovery', async t=>{
  const {fixture,recovery}=incidentFixture();
  const {alternatives,...base}=JSON.parse(recovery.publicText);
  const comparison=alternatives[0];
  const outputs=[
    {...base,comparison:null},
    {...base,comparison,alternatives:[]},
    {...base,comparison:{...comparison,why_not_selected:'Has a higher cost tier.'}},
    {...base,comparison:{...comparison,why_not_selected:'Lower conversational intelligence score 4.'}},
  ];
  fixture.judgments.forEach((lane,i)=>{lane.publicText=JSON.stringify(outputs[i]);});
  const {result,logged,calls}=await replay(t,fixture,{...v8,v9:true,v10: version >= 10,v11: version >= 11,v12: version >= 12, v13: version >= 13, v14: version >= 14, v15: version >= 15, v16: version === 16,expectedCalls:5,
    recoveryText:JSON.stringify({...base,comparison}),recoveryModel:recovery.model,recoveryProvider:'google'});
  assert.ok(result.accepted && result.recoveryJudgeUsed);
  assert.equal(logged.find(e=>e.label==='[RoutingJudges] completed')!.data.rejected,4);
  for(const reason of ['missing_eligible_comparison','ambiguous_comparison','price_claim_outside_qualified_cost_field','missing_rating'])
    assert.ok(calls[4].input.includes(reason),reason);
  for(const {input} of calls) {
    assert.equal(input.includes('"response_purpose_rules"'), version >= 10);
    assert.equal(input.includes('"allowed_evidence_basis_kinds"'), version >= 11);
    assert.equal(input.includes('AVAILABLE SOURCES:'), version >= 12);
    if (version >= 14) {
      assert.match(input,/The deliverable value must be one of reasoned_inference/);
      assert.doesNotMatch(input,/The deliverable value must be one of [^.]*reviewed_rating/);
    }
    assert.match(input,/COMPARISON REQUIRED:/);
    assert.match(input,/For BOTH reviewed_rating and reasoned_inference/);
    assert.match(input,/"comparison":\{"provider"/);
    assert.doesNotMatch(input,/Return one distinct eligible alternative when available, otherwise/);
  }
});

test('v12 exposes only sourced evidence kinds to the original and recovery judges', () => {
  const matrix = syntheticMatrix();
  const ordinary = ['reasoned_inference', 'documented_capability'];
  const event = {source_id:'source-1',outcome:'positive'};
  matrix.observed = [{feedback:{events:[null, {...event,source_id:''}],potentially_comparable:[event]},
    delivery:[null,{pass:1,ids:[]},{pass:0,ids:['id']},{pass:1,ids:['id'],comparability:'unassessed'}]}];
  assert.deepEqual(offeredJudgeBases(matrix, false), ordinary);
  matrix.observed = [{feedback:{events:[event]}}];
  assert.deepEqual(offeredJudgeBases(matrix, false), [...ordinary,'attributed_feedback']);
  matrix.observed = [{feedback:{potentially_comparable:[{...event,source_intent:'general-text',task_excerpt:'Short dialogue'}]},
    delivery:[{pass:1,ids:['receipt-id']}]}];
  assert.deepEqual(offeredJudgeBases(matrix, true), ['reviewed_rating',...ordinary,'attributed_feedback','verified_outcome']);
});

test('v14 judges cannot mix a deliverable with dialogue ratings or conceal conflicting evidence', () => {
  const conversation = {evidence_basis_kind:'reviewed_rating',material_dimensions:['contextual_continuity'],
    rating_evidence:['provider:example@1=8']};
  const deliverable = 'reasoned_inference';
  const flat = {understanding:{response_purpose:'deliverable'}};
  for (const quality_qualification of [undefined,null,[],{material_dimensions:['fake']},{rating_evidence:['bad']}])
    assert.equal(decodeJudgePurpose({...flat,quality_qualification}),false);
  const vote = (purpose: unknown, extra = {}, understanding = {}) => ({
    understanding, quality_qualification: {purpose, ...extra},
  });
  for (const purpose of [{deliverable,conversation}, {deliverable:'reviewed_rating'}, {deliverable:conversation},
    {conversation:{...conversation,other:'hidden'}}, {conversation:{...conversation,rating_evidence:null}},
    {unknown:conversation}, null, [], {}]) assert.equal(decodeJudgePurpose(vote(purpose)),false);
  for (const extra of [{rating_evidence:conversation.rating_evidence},{material_dimensions:[]},{evidence_basis_kind:deliverable}])
    assert.equal(decodeJudgePurpose(vote({deliverable},extra)),false);
  assert.equal(decodeJudgePurpose(vote({deliverable},{},{response_purpose:'conversation'})),false);
  const a = vote({deliverable}), b = vote({conversation});
  assert.ok(decodeJudgePurpose(a) && decodeJudgePurpose(b));
  assert.deepEqual(a,{understanding:{response_purpose:'deliverable'},quality_qualification:{evidence_basis_kind:deliverable}});
  assert.deepEqual(b,{understanding:{response_purpose:'conversation'},quality_qualification:conversation});
});

test('v14 Google and strict Chat Completions schemas exclude reviewed ratings from deliverables', () => {
  const schema = judgeSchema(['general-text'], ['text'], true, ['reviewed_rating','reasoned_inference'], true);
  for (const format of [schema,strictJudgeChatSchema(schema)]) {
    const fields = JSON.parse(JSON.stringify(format)).properties;
    assert.equal(fields.understanding.properties.response_purpose,undefined);
    const q = fields.quality_qualification;
    assert.equal(q.additionalProperties,false);
    assert.equal(q.properties.rating_evidence,undefined);
    assert.ok(q.required.includes('purpose'));
    const [draft, dialogue] = q.properties.purpose.anyOf;
    assert.deepEqual(draft.properties.deliverable.enum,['reasoned_inference']);
    assert.equal(draft.additionalProperties,false);
    assert.equal(dialogue.additionalProperties,false);
    const details = dialogue.properties.conversation;
    assert.equal(details.properties.material_dimensions.minItems,1);
    assert.ok(details.required.includes('rating_evidence'));
    assert.ok(details.properties.evidence_basis_kind.enum.includes('reviewed_rating'));
  }
});

// Minimized synthetic identities; no private conversation text or receipt data.
test('v17 rejects instruction echoes and a false blanket missing-ratings claim on the actual comparator only', () => {
  const matrix=syntheticMatrix();
  const value=judgment();
  const compared=value.alternatives[0];
  compared.quality_qualified=false;
  compared.qualification_reason='No measured evidence is supplied for the material conversational dimensions';
  assert.equal(routingJudgeRationaleDefect(matrix,value),'contradicted_missing_conversation_ratings:anthropic:fixture-beta');
  const other=structuredClone(matrix); other.rows[1][4]=[[6,'-'],0];
  assert.equal(routingJudgeRationaleDefect(other,value),null);
  const precise={...value,quality_qualification:{...value.quality_qualification,material_dimensions:['emotional_intelligence']}};
  assert.equal(routingJudgeRationaleDefect(matrix,precise),null);
  const fields: Array<[string, string]>=[['primary_objective','requested outcome'],['context_influence','relevant continuity or none'],
    ['quality_requirements','material requirements'],['response_constraints','binding limits or none']];
  for(const [field,echo] of fields) assert.equal(routingJudgeRationaleDefect(other,{...value,understanding:{[field]:echo}}),'copied_judge_placeholder:'+field);
  for(const [field,echo] of [['required_quality','specific task quality requirement'],['selected_fit','why selected meets it'],['evidence_basis','own supplied provenance or uncertain inference']])
    assert.equal(routingJudgeRationaleDefect(other,{...value,quality_qualification:{[field]:echo}}),'copied_judge_placeholder:'+field);
  assert.equal(routingJudgeRationaleDefect(other,{...value,selection_justification:'Explain task fit only. Use only the exact cited measurements. No tariff language.'}),'copied_judge_placeholder:selection_justification');
  assert.equal(routingJudgeRationaleDefect(other,{...value,understanding:{context_influence:'None'},quality_qualification:{comparative_uncertainty:'Unknown comparative outcomes.'}}),null);
  assert.equal(routingJudgeRationaleDefect(other,{...value,selection_justification:'Requested outcome is a short greeting.'}),null);
});

test('v17 four mocked judges reject two demonstrated invalid responses before aggregation, retaining valid votes without recovery', async t=>{
  const {fixture,context}=qualificationFixture(0);
  for(const [i,lane] of fixture.judgments.entries()){
    const {alternatives,...vote}=JSON.parse(lane.publicText!);
    const {evidence_basis_kind,material_dimensions,rating_evidence,...quality}=vote.quality_qualification;
    vote.quality_qualification={...quality,purpose:{conversation:{evidence_basis_kind,material_dimensions,rating_evidence}},feedback_comparability:[]};
    delete vote.understanding.response_purpose;
    vote.understanding.secondary_intents??=[];
    vote.understanding.secondary_objectives??=[];
    const comparison=alternatives[0];
    if(i===1)vote.understanding.primary_objective='requested outcome';
    if(i===3)comparison.qualification_reason='No measured evidence is supplied for the material conversational dimensions';
    lane.publicText=JSON.stringify({...vote,comparison});
  }
  const {result,logged}=await replay(t,fixture,{...v8,v9:true,v10:true,v11:true,v12:true,v13:true,v14:true,v15:true,v16:true,v17:true,context});
  const rejected=logged.filter(x=>x.label==='[RoutingJudges] rejected_decision_contract').map(x=>String(x.data.reason));
  assert.ok(rejected.includes('copied_judge_placeholder:primary_objective'));
  assert.ok(rejected.some(x=>x.startsWith('contradicted_missing_conversation_ratings:')));
  assert.equal(logged.find(x=>x.label==='[RoutingJudges] completed')!.data.valid,2);
  assert.ok(result.accepted && !result.recoveryJudgeUsed);
  assert.ok(result.selected.modelId==='fixture-alpha'||result.selected.modelId==='fixture-beta');
});
