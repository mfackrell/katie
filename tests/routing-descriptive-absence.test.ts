import test from 'node:test';
import assert from 'node:assert/strict';
import type { RoutingCapabilityMatrix } from '@/lib/router/capability-matrix';
import { routingJudgmentFactValidator } from '@/lib/router/routing-judgment-facts';

const matrix = {
  columns: ['provider_index', 'model', 'facts_index', 'prices', 'ratings'],
  providers: ['openai', 'google'],
  rows: [[0, 'fixture-6.1', 0, '-', '-'], [1, 'fixture-b', 0, '-', [[9, 8], 0]], [1, 'fixture-c', 0, '-', '-']],
  ratingColumns: [['conversational_intelligence'], ['emotional_intelligence']],
} as unknown as RoutingCapabilityMatrix;
const comparison = (why_not_selected: string, quality_qualified = false,
  qualification_reason = 'No measured evidence is supplied for the material conversational dimensions.') => ({
  selected: { provider: 'google', model: 'fixture-b' },
  alternatives: [{ provider: 'openai', model: 'fixture-6.1', why_not_selected, quality_qualified, qualification_reason }],
});
const check = routingJudgmentFactValidator(matrix, true, true, true, true);
const previous = routingJudgmentFactValidator(matrix, true, true, true);
const one = 'The alternative lacks measured interpersonal conversation ratings to verify performance on friendly client communication.';
const two = 'Fixture-6.1 is primarily geared to high-output and complex tasks lacking specialized conversational and emotional intelligence ratings needed for tone-sensitive short replies';

test('v12 accepts a bounded description of an unmeasured comparator only', () => {
  for (const reason of [one, two, 'It lacks domain-specific contextual continuity ratings for technical interviews.']) {
    assert.ok(previous(comparison(reason)).length, 'saved v11 outcomes are unchanged');
    assert.deepEqual(check(comparison(reason)), []);
    assert.ok(check(comparison(reason, true)).length);
    assert.ok(check(comparison(reason, false, 'Performance is unknown.')).length);
    assert.ok(check(comparison(reason.replace(/lack(?:s|ing)/, 'has'))).length);
  }
});

test('v12 descriptive modifiers cannot hide an assertion, rank, or number', () => {
  for (const reason of [
    one.replace('lacks', 'does not actually lack'), two.replace('lacking', 'never lacking'),
    one.replace('lacks', 'has lower'), two.replace('lacking', 'lacking higher'),
    one.replace('ratings', 'rating 9'), two.replace('ratings', 'ratings of 9/10'),
    two + ' and is therefore inferior', two + ' so it ranks lower',
    'fixture-c lacks specialized conversational ratings for this task.',
    'It lacks measured interpersonal conversation ratings but has emotional intelligence score 9.',
    'It lacks specialized conversational ratings for a task with verified outcomes.',
    'It has proven outcomes while lacking specialized conversational ratings for this task.',
    'It has positive user feedback but lacks specialized conversational ratings for this task.',
    'It lacks ' + 'domain '.repeat(100) + 'conversational ratings.',
  ]) assert.equal(check(comparison(reason))[0]?.code, 'missing_rating', reason);
});
