import test from 'node:test';
import assert from 'node:assert/strict';
import captured from './fixtures/routing-matrix-captured-judgments-dec3.json';
import { parseConsolidatedUnderstanding, reconcileVerbatimObjectiveEvidence } from '@/lib/router/model-intent';

const understanding = (quote: string) => ({intent: 'general-text', complexity: 'high', response_purpose: 'deliverable',
  provider_refusal_risk: 'low', primary_objective: 'Produce the requested schedule and proof',
  objective_evidence: [quote], context_influence: 'No prior context is needed',
  quality_requirements: 'An exact result and valid proof', response_constraints: 'No external research',
  required_capabilities: ['text']});
const parse = (quote: string, prompt: string) => parseConsolidatedUnderstanding(
  understanding(quote), prompt, 'openai:fixture-judge', 'The requested proof requires careful reasoning.');

test('actual Dec4 OpenAI quote is restored from whitespace drift to exact current source', () => {
  const fixture = captured.cases.find(value => value.label === 'Dec4-reasoning-resource-schedule')!;
  const text = fixture.judgments.find(value => value.provider === 'openai')!.publicText!;
  const original = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  assert.equal(fixture.prompt.includes(original.understanding.objective_evidence[0]), false);
  const result = parseConsolidatedUnderstanding(original.understanding, fixture.prompt,
    'openai:gpt-4.1-mini', original.selection_justification);
  assert.ok(result);
  const quote = result.decisionEvidence!.objective_evidence![0];
  assert.equal(fixture.prompt.includes(quote), true, 'downstream evidence is an exact original substring');
  assert.equal(quote.replace(/\s+/g, ' '), original.understanding.objective_evidence[0].trim().slice(0, 350));
  assert.equal(result.complexity, original.understanding.complexity, 'normalization cannot alter the judge understanding');
  assert.equal(result.intent, original.understanding.intent);
});

test('whitespace restoration retains exact Unicode offsets and never changes legacy classifier behavior', () => {
  const prompt = '🧭 Context: prior work.\n\nRequest: prove Katie’s\t\n exact schedule.';
  const quote = "prove Katie's exact schedule.";
  const result = parse(quote, prompt);
  assert.deepEqual(result?.decisionEvidence?.objective_evidence, ['prove Katie’s\t\n exact schedule.']);
  const classification = {intent: 'general-text' as const, preferred_provider: null,
    decision_evidence: {objective_evidence: [quote]}};
  assert.deepEqual(reconcileVerbatimObjectiveEvidence(classification, prompt), classification,
    'the existing classifier does not opt into whitespace restoration');
  assert.deepEqual(parse('exact schedule.', prompt)?.decisionEvidence?.objective_evidence, ['exact schedule.'],
    'a literal exact quote stays unchanged');
});

test('ambiguous, paraphrased, missing, historical or changed-token evidence is still rejected', () => {
  const prompt = 'Request: prove the\n\nexact schedule.';
  for (const quote of ['Prove the exact schedule.', 'prove the exact schedule!', 'prove exact schedule.',
    'justify the exact schedule.', 'prove the old schedule.', 'prove theexact schedule.', '']) {
    assert.equal(parse(quote, prompt), null, `not recoverable source evidence: ${JSON.stringify(quote)}`);
  }
  assert.equal(parse('prove the exact schedule.', 'prove the\nexact schedule. Later: prove the\t exact schedule.'), null,
    'two possible whitespace-normalized source ranges do not establish an unambiguous quote');
  const invalidIntent = {...understanding('prove the exact schedule.'), intent: 'mathematical_analysis'};
  assert.equal(parseConsolidatedUnderstanding(invalidIntent, prompt, 'grok:fixture-judge', 'A proof is needed.'), null,
    'a fabricated intent enum is not repaired by source normalization');
});
