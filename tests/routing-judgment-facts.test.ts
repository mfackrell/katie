import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import captured from './fixtures/routing-matrix-captured-judgments-dec3.json';
import { mentionsExactRoutingModel, routingJudgmentFactValidator } from '@/lib/router/routing-judgment-facts';
import * as matrixModule from '@/lib/router/capability-matrix';
import type { RoutingCapabilityMatrix } from '@/lib/router/capability-matrix';
import * as economics from '@/lib/router/control-plane-economics';
import { chooseRoutingWithLLM, type CandidateMetadata, type ProviderName } from '@/lib/router/model-intent';
import { getAccountingScope, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import type { RegistryRoutingModel } from '@/lib/models/registry';
import { getModelPrice } from '@/lib/standalone-accounting/pricing';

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
async function replay(t: TestContext, fixture: CapturedCase) {
  const matrix = fixture.matrix as unknown as RoutingCapabilityMatrix;
  t.mock.method(matrixModule, 'buildRoutingCapabilityMatrix', () => matrix);
  t.mock.method(economics, 'rankControlPlaneByActualCost', async (candidates: Parameters<typeof economics.rankControlPlaneByActualCost>[0]) => candidates);
  const calls: Array<{ provider: string; input: string; activity?: string; routingJudge?: true }> = [];
  const logged: Array<{ label: string; data: Record<string, unknown> }> = [];
  t.mock.method(console, 'info', (label: string, data: Record<string, unknown>) => { logged.push({ label, data }); });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Captured replay must not reach a network or paid provider.'); });
  const providers = fixture.judgments.map(original => {
    const name = original.provider as ProviderName;
    const provider: LlmProvider = {
      name, listModels: async () => [original.model],
      generate: async (params: ChatGenerateParams) => {
        const scope = getAccountingScope();
        calls.push({ provider: name, input: params.user, routingJudge: params.routingJudge,
          activity: scope?.kind === 'standalone' ? scope.context.activity : undefined });
        return { text: original.publicText ?? '', model: original.model, provider: name };
      },
    };
    return { provider, modelId: original.model };
  });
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
    } as RegistryRoutingModel]));
  const result = await runWithStandaloneAccounting({ userId: 'fixture-owner', actorId: 'fixture-actor',
    chatId: 'fixture-chat', requestId: fixture.requestId }, () => chooseRoutingWithLLM({
    prompt: fixture.prompt, intent: 'general-text', routing_mode: fixture.routingMode as 'best_value',
    consolidatedDecision: true, singleRoundDecision: true, candidates, decisionProviders: providers, registryLookup,
    modalityFlags: { has_images: false, has_video_input: false }, hardRouteContext: { hard_rule_applied: false, rule: '' },
    preferenceProfile: { prioritize_best_model_for_task: true, quality_over_cost_for: [], prefer_efficient_for: [],
      use_specialization_when_relevant: true, avoid_cost_or_speed_dominance_for_depth_tasks: true, hard_constraints_are_non_negotiable: true },
  }));
  assert.equal(calls.length, 4, 'only the four original decisions are consumed');
  assert.equal(new Set(calls.map(call => call.provider)).size, 4);
  assert.equal(new Set(calls.map(call => call.activity)).size, 4);
  for (const call of calls) {
    assert.equal(call.routingJudge, true);
    const sent = JSON.parse(call.input.slice(call.input.lastIndexOf('\n\n') + 2));
    assert.deepEqual(sent.candidate_matrix, matrix, 'validation uses the exact matrix supplied to every judge');
  }
  return { result, logged };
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
  assert.equal(logged.find(entry => entry.label === '[RoutingJudges] decision')!.data.validJudges, 1,
    'invalid intent and non-verbatim objective evidence remain rejected; the missing-tariff assertion is not excused');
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
