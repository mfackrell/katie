import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import * as admin from '@/lib/data/supabase/admin';
import {
  activeDocumentedRedirect, readDocumentedRuntimeEvidence, refreshDocumentedRuntimeEvidence,
} from '@/lib/models/provider-evidence';
import type { RegistryRoutingModel } from '@/lib/models/registry';
import type { MaintainedModelEvidence } from '@/lib/models/capability-learning';
import { buildRoutingCapabilityMatrix, compactRoutingCandidateProfiles,
  type RoutingCandidateProfile, type RoutingCapabilityMatrix } from '@/lib/router/capability-matrix';
import { modelAttributedFeedback, resolveRoutingEvidence, type ObservedModelFeedback } from '@/lib/router/observed-evidence';
import type { CandidateMetadata } from '@/lib/router/model-intent';
import { originalRoutingJudgeEvidence } from '@/lib/router/routing-judgment-facts';
import { runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import { freezePreparedRequest } from '@/lib/standalone-accounting/estimate';
import { getModelPrice } from '@/lib/standalone-accounting/pricing';
import type { LedgerAttempt } from '@/lib/standalone-accounting/types';

const NOW = '2026-12-05T00:01:00.000Z';
const MODEL = 'gemini-2.5-pro';
const TARGET = 'gemini-3.8-flash';
const owner = { userId: 'fixture-owner', actorId: 'fixture-actor', chatId: 'fixture-chat', requestId: 'fixture-request' };
const currentRuntime = () => readDocumentedRuntimeEvidence('google', MODEL, {}, NOW)!;
const candidate = (modelId: string): CandidateMetadata => ({
  providerName: 'google', modelId, supports_text: true, supports_vision: true,
  supports_video: false, supports_web_search: false, supports_image_generation: false,
  reasoning_depth_tier: 'medium', speed_tier: 'medium', cost_tier: 'medium', specialization_tags: [], prior_score: 0,
});
function registry(model: string, extra: Partial<RegistryRoutingModel> = {}): RegistryRoutingModel {
  return {
    provider_name: 'google', model_id: model, pricing_status: 'verified', capability_status: 'verified',
    pricing_input_per_1m: 1.25, pricing_output_per_1m: 10, routing_eligibility: 'restricted',
    confidence_tier: 'medium', confidence_score: 0.65, supports_text: true, supports_vision: true,
    supports_video: true, supports_web_search: false, supports_image_generation: false,
    reasoning_tier: 'high', speed_tier: 'medium', cost_tier: 'medium',
    context_window_tokens: 1048576, max_output_tokens: 65536,
    supported_endpoints: ['responses'], structured_output_documented: true, tool_calling_documented: true,
    ...extra,
  };
}
function ratedRegistry(model: string, sourceId: string, value: number, extra: Partial<RegistryRoutingModel> = {}) {
  return registry(model, {
    capability_ratings: { version: 'capability-ratings-v1', evidence_version: 'synthetic-test-only',
      provider: 'google', model_id: model, updated_at: '2026-11-30T00:00:00Z',
      ratings: { mathematical_analysis: { value, confidence: 'medium', evidence_ids: ['synthetic-test-only'],
        source_id: sourceId, configuration: 'controlled test fixture', observed_at: '2026-11-20T00:00:00Z',
        benchmark_model_version: model } } },
    capability_rating_sources: { [sourceId]: { dimension: 'mathematical_analysis', metric: sourceId,
      scope: 'Synthetic test fixture only', confidence: 'medium', url: 'https://example.invalid/test-only',
      method: 'synthetic test fixture', configuration_caveat: 'Never production evidence' } },
    ...extra,
  });
}
function profile(model: string): RoutingCandidateProfile {
  return { provider: 'google', model,
    capabilities: {text: true, vision: true, video: true, web_search: false, image_generation: false, status: 'verified'},
    context_limit_tokens: 1048576,
    pricing: { input_nano_usd: '1250', output_nano_usd: '10000', cached_input_nano_usd: '125', max_output_tokens: 65536,
      tiers: [{aboveInputTokens: 200000, inputNanoUsd: '2500', outputNanoUsd: '15000'}],
      scenario: {sample_count: 1, expected_output_tokens: 80, expected_generation_plus_observed_overhead_micro_usd: '800',
        serialized_request: {status: 'estimated', inputTokens: 20, outputAllowance: 80, estimatedCostMicrousd: '800'}} },
    comparative_quality: {status: 'limited fixture evidence', observations: [],
      feedback: {positive: 0, negative: 1, ambiguous: 0,
        evidence: [{source: 'message_reaction', source_id: `old-feedback-${model}`, outcome: 'negative'}]},
      maintained_measurements: {checked_at: NOW, sample_count: 1,
        measurements: [{request_id: `old-measurement-${model}`, observed_at: '2026-11-30T00:00:00Z',
          input_tokens: 20, output_tokens: 80, provider_elapsed_ms: 500, cost_micro_usd: '800'}]} },
  };
}
function row(matrix: RoutingCapabilityMatrix, model = MODEL) {
  const found = matrix.rows.find(value => value[1] === model);
  assert.ok(found);
  return found;
}
function facts(matrix: RoutingCapabilityMatrix, model = MODEL) {
  return matrix.facts[Number(row(matrix, model)[matrix.columns.indexOf('facts_index')])];
}
function priceSource(matrix: RoutingCapabilityMatrix, model = MODEL) {
  const reference = row(matrix, model)[matrix.columns.indexOf('price_source_index')] ?? matrix.defaultPriceSource;
  return typeof reference === 'number' ? matrix.priceSources?.[reference] : undefined;
}
function assertUnknownCurrentProjection(matrix: RoutingCapabilityMatrix) {
  for (const column of ['prices', 'ratings', 'observed_index']) {
    const value = row(matrix)[matrix.columns.indexOf(column)];
    assert.ok(value === undefined || value === '-', `${column} must not describe the original runtime or an unproved replacement`);
  }
  assert.deepEqual(priceSource(matrix), {status: 'missing', kind: 'unknown', reason: 'documented_runtime_redirect'});
  const runtime = activeDocumentedRedirect(currentRuntime(), 'google', MODEL, NOW)!;
  assert.deepEqual(facts(matrix), ['?????', '-', '-', '-', '-', '-', '-',
    [TARGET, '2026-12-01', runtime.source.retrievedAt]]);
  assert.match(matrix.definitions.facts, /not a live receipt/);
  assert.match(matrix.definitions.facts, /original-model evidence is historical/);
}

test('documented redirect removes current applicability without mutating or transferring original evidence', () => {
  const profiles = [profile(MODEL), profile(TARGET)];
  const lookup = new Map([
    [`google:${MODEL}`, ratedRegistry(MODEL, 'original-model-rating', 3, {documented_runtime: currentRuntime()})],
    [`google:${TARGET}`, ratedRegistry(TARGET, 'target-own-rating', 7)],
  ]);
  const before = JSON.stringify({profiles, lookup: [...lookup]});
  const matrix = compactRoutingCandidateProfiles(profiles, lookup, NOW);
  assertUnknownCurrentProjection(matrix);
  assert.deepEqual(matrix.ratingColumns?.map(column => column[1]), ['target-own-rating']);
  assert.deepEqual((row(matrix, TARGET)[matrix.columns.indexOf('ratings')] as unknown[][])[0], [7]);
  assert.deepEqual((row(matrix, TARGET)[matrix.columns.indexOf('prices')] as unknown[]).slice(0, 3), [1250, 10000, 125],
    'the target retains only its independently supplied test profile; the alias never inherits it');
  const targetObserved = matrix.observed?.[Number(row(matrix, TARGET)[matrix.columns.indexOf('observed_index')])];
  assert.match(JSON.stringify(targetObserved), /old-feedback-gemini-3\.8-flash/);
  assert.doesNotMatch(JSON.stringify(matrix), /original-model-rating|old-feedback-gemini-2\.5-pro|old-measurement-gemini-2\.5-pro/);
  assert.equal(JSON.stringify({profiles, lookup: [...lookup]}), before, 'projection cannot alter stored history or input objects');
});

test('registry-read failure cannot revive the static original-model tariff or direct profile claims', () => {
  const staticPrice = getModelPrice('google', MODEL);
  assert.ok(staticPrice, 'the regression fixture must actually have an old static tariff to fall back to');
  const original = JSON.stringify(staticPrice);
  assertUnknownCurrentProjection(buildRoutingCapabilityMatrix([candidate(MODEL)], undefined, undefined, NOW));
  assertUnknownCurrentProjection(compactRoutingCandidateProfiles([profile(MODEL)], undefined, NOW));
  assert.equal(JSON.stringify(getModelPrice('google', MODEL)), original, 'accounting prices remain immutable');
});

test('active redirect has an explicit unknown price source even when other candidates share a catalog default', () => {
  const names = Array.from({length: 100}, (_, index) => `synthetic-unredirected-${index}`);
  const lookup = new Map(names.map(model => [`google:${model}`, registry(model, {
    routing_pricing: {status: 'available', catalog_version: 'fixture-catalog', retrieved_at: NOW,
      source_kind: 'third_party_catalog', confidence: 'medium'},
  })]));
  lookup.set(`google:${MODEL}`, registry(MODEL, {routing_pricing: {
    status: 'available', catalog_version: 'fixture-catalog', retrieved_at: NOW,
    source_kind: 'third_party_catalog', confidence: 'medium', price: getModelPrice('google', MODEL),
  }}));
  const matrix = compactRoutingCandidateProfiles([...names.map(profile), profile(MODEL)], lookup, NOW);
  assert.equal(typeof matrix.defaultPriceSource, 'number');
  assert.equal(matrix.priceSources?.[matrix.defaultPriceSource!].status, 'available');
  assertUnknownCurrentProjection(matrix);
});

test('the dated evidence boundary does not invent earlier authority, later migrations or similarly named aliases', () => {
  const evidence = currentRuntime();
  const sourceObservedAt = evidence.facts[0].source.retrievedAt;
  const beforeObservation = new Date(Date.parse(sourceObservedAt) - 1).toISOString();
  assert.equal(readDocumentedRuntimeEvidence('google', MODEL, {}, beforeObservation), undefined);
  const earlier = compactRoutingCandidateProfiles([profile(MODEL)], undefined, beforeObservation);
  assert.ok(Array.isArray(row(earlier)[earlier.columns.indexOf('prices')]));
  assertUnknownCurrentProjection(compactRoutingCandidateProfiles([profile(MODEL)], undefined, sourceObservedAt));
  const inventedFuture = structuredClone(evidence);
  const redirect = inventedFuture.facts.find(fact => fact.kind === 'redirect')!;
  if (redirect.kind === 'redirect') { redirect.targetModelId = 'unproved-future-model'; redirect.effectiveAt = '2099-01-01'; }
  const projected = compactRoutingCandidateProfiles([profile(MODEL)], new Map([
    [`google:${MODEL}`, registry(MODEL, {documented_runtime: inventedFuture})],
  ]), NOW);
  assertUnknownCurrentProjection(projected);
  assert.doesNotMatch(JSON.stringify(projected), /unproved-future-model/);
  for (const unknownModel of ['gemini-2.5-pro-variant', 'gemini-2.5-pro-2026-12-01', 'argon']) {
    const unknown = compactRoutingCandidateProfiles([profile(unknownModel)], undefined, NOW);
    assert.ok(Array.isArray(row(unknown, unknownModel)[unknown.columns.indexOf('prices')]));
    assert.equal(facts(unknown, unknownModel)[7], undefined, 'no prefix or undocumented migration inference');
  }
  assert.equal(activeDocumentedRedirect(evidence, 'openai', MODEL, NOW), undefined);
  assert.equal(activeDocumentedRedirect(evidence, 'google', TARGET, NOW), undefined);
});

test('failed background refresh preserves its original dated conflict without making the evidence newly observed', async () => {
  const evidence = currentRuntime();
  const original = JSON.stringify(evidence);
  let calls = 0;
  const refreshAt = '2026-12-06T00:01:00.000Z';
  const refreshed = await refreshDocumentedRuntimeEvidence('google', [MODEL],
    new Map([[MODEL, {documented_runtime: evidence}]]), refreshAt,
    async () => {calls++; throw Error('Controlled offline source failure');});
  assert.equal(calls, 1, 'one public source is attempted; this fixture performs no network I/O');
  assert.deepEqual(refreshed.get(MODEL), evidence);
  const matrix = compactRoutingCandidateProfiles([profile(MODEL)], new Map([
    [`google:${MODEL}`, registry(MODEL, {documented_runtime: refreshed.get(MODEL)})],
  ]), refreshAt);
  assertUnknownCurrentProjection(matrix);
  assert.notEqual((facts(matrix)[7] as unknown[])[2], refreshAt);
  assert.equal(JSON.stringify(evidence), original);
});

function maintained(model: string): MaintainedModelEvidence {
  return { checked_at: NOW, sample_count: 1, ratings: {}, rating_sources: {},
    feedback: [{request_id: `prior-${model}`, provider: 'google', model, intent: 'general-text',
      source: 'message_reaction', source_id: `feedback-${model}`, observed_at: '2026-12-04T23:00:00Z',
      dimension: 'instruction_following', outcome: 'negative', confidence: 'direct_response_reaction',
      excerpt: 'Synthetic test correction', source_sha256: 'a'.repeat(64), verified_at: NOW, task_excerpt: 'Synthetic fixture'}],
    measurements: [{request_id: `prior-${model}`, observed_at: '2026-12-04T23:00:00Z', verified_at: NOW,
      source_intent: 'general-text', input_tokens: 20, output_tokens: 80, cost_micro_usd: '800', provider_elapsed_ms: 500}],
  };
}

test('consolidated evidence leaves original feedback historical and target observations exact, with no request-time reads', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(NOW)});
  const db = mock.method(admin, 'getSupabaseAdminClient', () => {throw Error('No request-time raw evidence read');});
  const network = mock.method(globalThis, 'fetch', async () => {throw Error('No request-time source refresh');});
  const lookup = new Map([
    [`google:${MODEL}`, registry(MODEL, {documented_runtime: currentRuntime(), maintained_evidence: maintained(MODEL)})],
    [`google:${TARGET}`, registry(TARGET, {maintained_evidence: maintained(TARGET)})],
  ]);
  const before = JSON.stringify([...lookup]);
  try {
    const projected = await runWithStandaloneAccounting(owner, () => resolveRoutingEvidence(
      [candidate(MODEL), candidate(TARGET)], [], undefined, undefined, true, undefined, {mode: 'consolidated', registryLookup: lookup}));
    assert.deepEqual(projected.candidates[`google:${MODEL}`].quality.observations, []);
    assert.equal(projected.candidates[`google:${MODEL}`].quality.feedback, undefined);
    assert.equal(projected.candidates[`google:${MODEL}`].quality.maintained_measurements, undefined);
    assert.match(JSON.stringify(projected.candidates[`google:${MODEL}`].economics), /original-model tariffs/);
    assert.equal(projected.candidates[`google:${TARGET}`].quality.feedback?.potentially_comparable?.[0].source_id, `feedback-${TARGET}`);
    assert.equal(projected.candidates[`google:${TARGET}`].quality.maintained_measurements?.measurements[0].request_id, `prior-${TARGET}`);
    const fallback = await runWithStandaloneAccounting(owner, () => resolveRoutingEvidence(
      [candidate(MODEL)], [], undefined, undefined, false, undefined, {mode: 'consolidated'}));
    assert.match(fallback.candidates[`google:${MODEL}`].quality.status, /original-model evidence remains historical/);
    assert.equal(db.mock.callCount(), 0);
    assert.equal(network.mock.callCount(), 0);
    assert.equal(JSON.stringify([...lookup]), before);
    const historical = modelAttributedFeedback(maintained(MODEL).feedback as ObservedModelFeedback[],
      'google', MODEL, 'general-text', Date.parse(NOW));
    assert.equal(historical?.negative, 1, 'the historical attribution API and stored evidence remain intact');
  } finally {db.mock.restore(); network.mock.restore();}
});

test('durable replay returns the frozen original matrix even after a documented runtime change', () => {
  const sourceObservedAt = currentRuntime().facts[0].source.retrievedAt;
  const beforeObservation = new Date(Date.parse(sourceObservedAt) - 1).toISOString();
  const original = compactRoutingCandidateProfiles([profile(MODEL)], undefined, beforeObservation);
  const prompt = 'Synthetic replay request';
  const user = 'Frozen original request\n\n' + JSON.stringify({prompt, routing_mode: 'best_answer', candidate_matrix: original});
  const prepared = freezePreparedRequest('openai', 'fixture-judge', '/v1/chat/completions', {
    model: 'fixture-judge', messages: [{role: 'user', content: user}], max_tokens: 100,
  });
  const attempt = {id: 'fixture-attempt', owner_id: owner.userId, actor_id: owner.actorId, chat_id: owner.chatId,
    request_id: owner.requestId, provider: 'openai', model: 'fixture-judge', state: 'settled',
    prepared_hash: prepared.hash, prepared_payload: prepared as unknown as Record<string, unknown>} as LedgerAttempt;
  const frozen = JSON.stringify(attempt);
  const current = compactRoutingCandidateProfiles([profile(MODEL)], undefined, NOW);
  assertUnknownCurrentProjection(current);
  const resumed = originalRoutingJudgeEvidence(attempt, {...owner, sourceLabel: 'openai:fixture-judge', prompt, routingMode: 'best_answer'});
  assert.deepEqual(resumed?.matrix, original);
  assert.ok(Array.isArray(row(resumed!.matrix)[resumed!.matrix.columns.indexOf('prices')]));
  assert.equal(JSON.stringify(attempt), frozen, 'current projection never rewrites an immutable ledger attempt');
});
