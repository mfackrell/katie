/**
 * Offline serializer qualification. This module never sends model requests,
 * reads credentials, changes budgets, or labels mock decisions as live evidence.
 * The CLI consumes an actual retained routing candidate capture and registry.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

export const CASES = Object.freeze(JSON.parse(readFileSync(
  new URL('./routing-matrix-fixtures.json', import.meta.url), 'utf8')).cases);
export const ROUTING_MODES = Object.freeze(['best_answer', 'best_value']);
export const REQUIRED_CATEGORIES = Object.freeze([
  'casual_conversation', 'complex_reasoning', 'coding', 'financial_analysis', 'emotionally_nuanced',
]);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export function contentHash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');
}
export function serializedSize(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  return { characters: serialized.length, utf8Bytes: Buffer.byteLength(serialized, 'utf8'), sha256: contentHash(serialized) };
}
export function reductionFraction(before, after) {
  if (!Number.isFinite(before) || before <= 0 || !Number.isFinite(after) || after < 0) {
    throw new Error('Positive baseline and nonnegative measured output sizes are required.');
  }
  return 1 - after / before;
}

function timingSummary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = fraction => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
  return { samples: samples.length, meanMs: samples.reduce((a, b) => a + b, 0) / samples.length,
    p50Ms: at(0.5), p95Ms: at(0.95) };
}

/** Entire candidate structures are measured, including shared dictionaries. */
export function measurePreparationPair({ baseline, optimized, iterations = 30, clock = () => performance.now() }) {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000) {
    throw new Error('Iterations must be an integer between 1 and 1000.');
  }
  const samples = { baseline: [], optimized: [] };
  const builders = { baseline, optimized };
  const outputs = {};
  // Warm both implementations symmetrically; never include warmup in timings.
  baseline(); optimized();
  for (let index = 0; index < iterations; index++) {
    for (const arm of index % 2 ? ['optimized', 'baseline'] : ['baseline', 'optimized']) {
      const started = clock();
      const value = builders[arm]();
      const serialized = JSON.stringify(value);
      const elapsed = clock() - started;
      if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Invalid monotonic timing measurement.');
      if (outputs[arm] !== undefined && outputs[arm] !== serialized) {
        throw new Error(`${arm} candidate preparation changed during a frozen comparison.`);
      }
      outputs[arm] = serialized;
      samples[arm].push(elapsed);
    }
  }
  return {
    baseline: { input: serializedSize(outputs.baseline), localPreparation: timingSummary(samples.baseline) },
    optimized: { input: serializedSize(outputs.optimized), localPreparation: timingSummary(samples.optimized) },
    reduction: reductionFraction(outputs.baseline.length, outputs.optimized.length),
    serialized: outputs,
  };
}

function candidateKey(row) { return `${row.provider}:${row.model}`; }

/** Normalize only numeric database fields whose runtime schema is numeric. */
export function capturedRegistryLookup(records) {
  if (!Array.isArray(records)) throw new Error('Registry capture must contain records.');
  return new Map(records.map(record => {
    const row = { ...record };
    for (const key of ['pricing_input_per_1m', 'pricing_output_per_1m', 'confidence_score']) {
      if (typeof row[key] === 'string' && row[key].trim() !== '' && Number.isFinite(Number(row[key]))) {
        row[key] = Number(row[key]);
      }
    }
    return [`${row.provider_name}:${row.model_id.trim().replace(/^models\//i, '').toLowerCase()}`, row];
  }));
}

/**
 * This compares payload representations, not a live routing experiment. Every
 * representative request is byte-identical between its two arms. The original
 * captured evidence stays frozen solely to reproduce and size the old payload;
 * it is NOT attributed to outcomes on these synthetic representative requests.
 */
export function qualifyCapturedInput({ capture, registry, buildCandidate, buildBaseline, buildOptimized,
  iterations = 30, cases = CASES, registryProjector = capturedRegistryLookup,
  registryProjection = 'Captured fields without an evidence-refresh projection', onCandidateInputs }) {
  if (!capture || !Array.isArray(capture.candidates) || capture.candidates.length === 0) {
    throw new Error('A nonempty captured eligible candidate list is required.');
  }
  if (new Set(capture.candidates.map(candidateKey)).size !== capture.candidates.length ||
      capture.candidates.some(row => !row.provider || !row.model)) {
    throw new Error('Captured candidate identities must be present and unique.');
  }
  const categories = [...new Set(cases.map(item => item.category))];
  if (REQUIRED_CATEGORIES.some(category => !categories.includes(category))) {
    throw new Error('All five requested representative categories are required.');
  }
  const normalizedRows = [...capturedRegistryLookup(registry.records).values()];
  const lookup = registryProjector(normalizedRows, registry.observedAt);
  if (!(lookup instanceof Map)) throw new Error('Registry projection must produce the actual routing lookup.');
  const evidence = { overhead: { status: 'unknown' }, candidates: Object.fromEntries(
    capture.candidates.map(row => [candidateKey(row), {
      quality: row.comparative_quality,
      economics: row.pricing?.scenario ?? { status: 'unknown', reason: 'No captured scenario' },
    }])) };
  const rows = [];
  const originalCandidateHash = contentHash(capture.candidates);
  const originalCandidateSize = serializedSize(capture.candidates);
  for (const fixture of cases) {
    const candidates = capture.candidates.map(row => buildCandidate(row.provider, row.model, fixture.request.intent, lookup));
    const legacy = () => candidates.map(candidate => buildBaseline(candidate, fixture.request.prompt,
      fixture.request.conversation_context, lookup, evidence.candidates[`${candidate.providerName}:${candidate.modelId}`]));
    const regenerated = legacy();
    // A newer registry/price snapshot cannot silently change the comparison.
    if (contentHash(regenerated) !== originalCandidateHash) {
      throw new Error('Frozen baseline did not reproduce the captured profiles; reconcile registry/pricing snapshot drift before comparison.');
    }
    const prepared = measurePreparationPair({ baseline: legacy,
      optimized: () => buildOptimized(candidates, lookup, evidence), iterations });
    if (onCandidateInputs) onCandidateInputs({ ...prepared.serialized, caseId: fixture.id });
    for (const mode of ROUTING_MODES) {
      const request = { ...fixture.request, routing_mode: mode };
      const before = JSON.stringify({ ...request, candidates: JSON.parse(prepared.serialized.baseline) });
      const after = JSON.stringify({ ...request, candidate_matrix: JSON.parse(prepared.serialized.optimized) });
      rows.push({
        caseId: fixture.id, category: fixture.category, routingMode: mode,
        identicalRequestSha256: contentHash(request),
        candidateCount: candidates.length, candidateOrderSha256: contentHash(capture.candidates.map(candidateKey)),
        candidateInput: { baseline: prepared.baseline.input, optimized: prepared.optimized.input,
          reductionFraction: prepared.reduction, meets90PercentTarget: prepared.reduction >= 0.9 },
        controlledRequestData: { baseline: serializedSize(before), optimized: serializedSize(after),
          excludes: 'Shared routing instructions and provider serialization envelope; this is not the complete judge request.' },
        localProfilePreparation: {
          baseline: prepared.baseline.localPreparation, optimized: prepared.optimized.localPreparation,
          scope: 'In-memory profile construction plus JSON serialization; excludes candidate eligibility, native token counting, history reads and provider/network latency.',
          sharedAcrossRoutingModes: true,
        },
        live: { candidatePreparationMs: null, routingDecisionMs: null, totalResponseMs: null,
          routingInputTokens: null, totalInferenceCostMicroUsd: null, modelSelectionQuality: null, actualResponseQuality: null },
      });
    }
  }
  return {
    version: 'routing-matrix-offline-qualification-v1', generatedAt: new Date().toISOString(),
    provenance: {
      source: capture.source, attemptId: capture.attemptId, requestId: capture.requestId,
      observedAt: capture.observedAt, candidatePayloadSha256: originalCandidateHash,
      candidateCount: capture.candidates.length,
      capturedSerializedCandidateCharacters: originalCandidateSize.characters,
      sourceReportedPostgresFormattedCandidateCharacters: capture.postgresFormattedCandidateCharacters ?? null,
      sourceReportedFullRoutingInputCharacters: capture.briefCharacters ?? null,
      registryObservedAt: registry.observedAt,
      registrySnapshotSha256: contentHash(registry.records),
      registryProjection,
      projectedRoutingRegistrySha256: contentHash([...lookup.entries()]),
    },
    measurement: { characterUnit: 'JavaScript UTF-16 code units; UTF-8 byte counts reported separately',
      inputSizeIncludes: 'All matrix rows, definitions, facts, prices, evidence and other serialized matrix fields',
      paidCalls: 0, tokens: 'Not measured; no chars-per-token conversion is used',
      liveQualification: 'NOT RUN: local serialization cannot establish routing quality, response quality, inference cost or production latency.',
      syntheticRequestsUseCapturedEvidenceFor: 'Payload size only; no observed quality result is attributed to these fixtures.' },
    sizeTargetPassed: rows.every(row => row.candidateInput.meets90PercentTarget),
    deployQualification: 'INCOMPLETE_REQUIRES_LIVE_PAIRED_MEASUREMENTS_AND_INDEPENDENT_REVIEW',
    cases: rows,
  };
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!['--baseline', '--registry', '--compiled-root', '--output', '--iterations', '--reviewed-ratings', '--token-input-output'].includes(argv[index]) || !argv[index + 1]) {
      throw new Error('Usage: --baseline capture.json --registry registry.json --compiled-root .test-dist [--output report.json] [--iterations 30] [--reviewed-ratings true|false] [--token-input-output private-inputs.json]');
    }
    result[argv[index].slice(2)] = argv[index + 1];
  }
  if (!result.baseline || !result.registry || !result['compiled-root']) throw new Error('Baseline, registry and compiled-root are required.');
  if (result['reviewed-ratings'] && !['true', 'false'].includes(result['reviewed-ratings'])) throw new Error('reviewed-ratings must be true or false.');
  return result;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const require = createRequire(import.meta.url);
  const root = resolve(args['compiled-root']);
  const intent = require(resolve(root, 'lib/router/model-intent.js'));
  const matrix = require(resolve(root, 'lib/router/capability-matrix.js'));
  const registryModule = require(resolve(root, 'lib/models/registry.js'));
  const ratings = require(resolve(root, 'lib/models/capability-ratings.js'));
  const projectReviewedRatings = args['reviewed-ratings'] !== 'false';
  let tokenInputs;
  const report = qualifyCapturedInput({
    capture: JSON.parse(readFileSync(args.baseline, 'utf8')),
    registry: JSON.parse(readFileSync(args.registry, 'utf8')),
    buildCandidate: intent.buildCandidateMetadata, buildBaseline: intent.buildNeutralDecisionEvidence,
    buildOptimized: matrix.buildRoutingCapabilityMatrix,
    iterations: args.iterations ? Number(args.iterations) : 30,
    registryProjector: (records, observedAt) => {
      if (!Number.isFinite(Date.parse(observedAt))) throw new Error('The registry observation timestamp is required.');
      const providers = [...new Set(records.map(row => row.provider_name))].map(name => ({ name }));
      const projected = projectReviewedRatings ? records.map(row => ({ ...row,
        source_metadata: ratings.refreshCapabilityRatingMetadata(row.provider_name, row.model_id,
          row.source_metadata ?? {}, observedAt),
      })) : records;
      return registryModule.snapshotToLookup(registryModule.buildRoutingRegistrySnapshot(providers, projected, observedAt));
    },
    registryProjection: projectReviewedRatings
      ? 'Offline projection of the reviewed evidence through the existing registry refresh; no database write or live refresh was performed'
      : 'Existing persisted evidence projected through the actual routing registry snapshot',
    onCandidateInputs: args['token-input-output'] ? pair => { tokenInputs ??= pair; } : undefined,
  });
  const output = JSON.stringify(report, null, 2) + '\n';
  if (args.output) writeFileSync(args.output, output);
  else process.stdout.write(output);
  if (args['token-input-output']) writeFileSync(args['token-input-output'], JSON.stringify({
    version: 'routing-candidate-texts-v1', ...tokenInputs,
  }) + '\n', { mode: 0o600 });
  // This exit status concerns only the explicit size gate, never live readiness.
  if (!report.sizeTargetPassed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
