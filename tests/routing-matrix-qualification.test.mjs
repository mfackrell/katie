import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES, contentHash, capturedRegistryLookup, measurePreparationPair, qualifyCapturedInput,
  reductionFraction, serializedSize } from '../scripts/qualification/routing-matrix-qualification.mjs';

test('qualification counts the complete matrix, including shared definitions and evidence', () => {
  const legacy = [{ model: 'fixture', verbose: 'x'.repeat(1000) }];
  const matrix = { rows: [['fixture', 8]], definitions: 'y'.repeat(950), evidence: { source: 'fixture-only' } };
  let time = 0;
  const result = measurePreparationPair({ baseline: () => legacy, optimized: () => matrix,
    iterations: 3, clock: () => time++ });
  assert.equal(result.optimized.input.characters, JSON.stringify(matrix).length);
  assert.ok(result.reduction < 0.9, 'short rows alone cannot establish the required reduction');
  assert.equal(result.baseline.localPreparation.samples, 3);
  assert.equal(result.optimized.localPreparation.meanMs, 1);
});

test('qualification separates UTF-16 character counts from UTF-8 bytes and never estimates tokens', () => {
  const result = serializedSize('A🧮');
  assert.equal(result.characters, 3);
  assert.equal(result.utf8Bytes, 5);
  assert.equal(result.tokens, undefined);
  assert.throws(() => reductionFraction(0, 1), /Positive baseline/);
});

test('frozen comparison rejects payload drift instead of reporting a favorable timing', () => {
  let changed = 0;
  assert.throws(() => measurePreparationPair({ baseline: () => [{ id: ++changed }],
    optimized: () => [], iterations: 2 }), /changed during a frozen comparison/);
});

test('captured registry normalization preserves unknown pricing and capability evidence', () => {
  const rows = capturedRegistryLookup([{ provider_name: 'openai', model_id: 'models/Fixture',
    pricing_input_per_1m: '2.5', pricing_output_per_1m: null, confidence_score: '0.65',
    supports_vision: null, source_metadata: { evidence: 'retained' } }]);
  assert.deepEqual(rows.get('openai:fixture'), { provider_name: 'openai', model_id: 'models/Fixture',
    pricing_input_per_1m: 2.5, pricing_output_per_1m: null, confidence_score: 0.65,
    supports_vision: null, source_metadata: { evidence: 'retained' } });
});

const capturedProfile = { provider: 'openai', model: 'fixture', capabilities: { text: true },
  comparative_quality: { status: 'unknown', observations: [] }, description: 'fixture-only '.repeat(500) };
const capture = { source: 'synthetic test only', candidates: [capturedProfile],
  postgresFormattedCandidateCharacters: 99999, briefCharacters: 100000 };
const options = {
  capture, registry: { records: [] }, iterations: 1,
  buildCandidate: (providerName, modelId) => ({ providerName, modelId }),
  buildBaseline: () => capturedProfile,
  buildOptimized: () => ({ version: 1, columns: ['provider', 'model'], definitions: 'fixture-only', rows: [['openai', 'fixture']] }),
};

test('five identical request pairs in both routing modes remain explicitly unqualified for live quality', () => {
  const captured = [];
  const result = qualifyCapturedInput({ ...options, onCandidateInputs: pair => captured.push(pair) });
  assert.equal(result.cases.length, 10);
  assert.equal(new Set(result.cases.map(row => row.category)).size, 5);
  assert.deepEqual([...new Set(result.cases.map(row => row.routingMode))], ['best_answer', 'best_value']);
  assert.equal(result.provenance.capturedSerializedCandidateCharacters, JSON.stringify(capture.candidates).length,
    'measure the actual serialization instead of trusting a formatted SQL length');
  assert.equal(result.measurement.paidCalls, 0);
  assert.equal(result.sizeTargetPassed, true);
  assert.match(result.deployQualification, /^INCOMPLETE/);
  assert.equal(captured.length, 5);
  assert.equal(contentHash(captured[0].baseline), result.cases[0].candidateInput.baseline.sha256);
  assert.equal(contentHash(captured[0].optimized), result.cases[0].candidateInput.optimized.sha256);
  for (const row of result.cases) {
    assert.ok(Object.values(row.live).every(value => value === null));
    assert.equal(row.identicalRequestSha256, contentHash({
      ...CASES.find(fixture => fixture.id === row.caseId).request, routing_mode: row.routingMode,
    }));
  }
});

test('candidate identity drift, missing categories and changed legacy facts block comparison', () => {
  assert.throws(() => qualifyCapturedInput({ ...options, capture: { candidates: [capturedProfile, capturedProfile] } }), /identities/);
  assert.throws(() => qualifyCapturedInput({ ...options, cases: CASES.slice(0, 4) }), /five requested/);
  assert.throws(() => qualifyCapturedInput({ ...options, buildBaseline: () => ({ ...capturedProfile, capabilities: { text: false } }) }), /snapshot drift/);
});

test('financial and resource-constrained fixtures retain exact independently checkable answers', () => {
  const finance = CASES.find(row => row.category === 'financial_analysis');
  const income = 120000 - 50000 - 30000 - 10000 - 2000;
  const operating = 90000 - 65000 - 30000 - 2000;
  const ending = 80000 + operating - 20000 - 5000;
  assert.equal(income, 28000); assert.equal(operating, -7000); assert.equal(ending, 48000);
  assert.match(finance.acceptance.join(' '), /\$28,000.*−\$7,000.*\$48,000/);
  const schedule = [['A', 0, 2], ['B', 0, 3], ['C', 2, 6], ['D', 6, 8], ['E', 8, 11]];
  assert.equal(schedule.at(-1)[2], 2 + 4 + 2 + 3);
  assert.ok(schedule[2][2] <= schedule[3][1], 'C and D never overlap');
});
