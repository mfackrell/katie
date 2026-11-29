import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiProvider } from '@/lib/providers/openai-provider';
import { GoogleProvider } from '@/lib/providers/google-provider';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import { isControlPlanePreparationOnly, quoteSerializedRoutingRequest, rankControlPlaneByActualCost } from '@/lib/router/control-plane-economics';
import { getAccountingScope, runWithOrchestratorAccounting, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import { PRICING_SNAPSHOT } from '@/lib/standalone-accounting/pricing';

const owner = { userId: 'fixture-owner', actorId: 'fixture-actor', chatId: 'fixture-chat', requestId: 'fixture-quote' };
const params = { name: 'Katie', persona: 'Return a short answer.', summary: '', history: [], user: 'Synthetic adapter regression.' };
const adapters = [
  { provider: 'openai', model: 'gpt-4o-mini', endpoint: '/v1/chat/completions' },
  { provider: 'openai', model: 'gpt-5-mini', endpoint: '/v1/responses' },
  { provider: 'google', model: 'gemini-2.5-flash', endpoint: '/v1beta/models/gemini-2.5-flash:generateContent' },
] as const;

function logs(t: TestContext) {
  return {
    info: t.mock.method(console, 'info', () => {}),
    warn: t.mock.method(console, 'warn', () => {}),
    error: t.mock.method(console, 'error', () => {}),
  };
}
function adapter(name: 'openai' | 'google') {
  return name === 'openai' ? new OpenAiProvider('fixture-not-a-real-key') : new GoogleProvider('fixture-not-a-real-key');
}
function ordinalCount() {
  const scope = getAccountingScope();
  assert.equal(scope?.kind, 'standalone');
  return scope?.kind === 'standalone' ? scope.counter.size : -1;
}

for (const entry of adapters) for (const stream of [false, true]) {
  const label = `${entry.provider}/${entry.model} ${stream ? 'streaming' : 'normal'}`;
  test(`${label}: real serialized quote is silent and cannot transmit or allocate attempts`, async t => {
    const output = logs(t);
    const transport = t.mock.method(globalThis, 'fetch', async () => { throw Error('Quotation must not reach any network or ledger transport'); });
    const real = adapter(entry.provider);
    const stops: unknown[] = [];
    let auditWrites = 0;
    const quoted: LlmProvider = {
      name: real.name,
      listModels: () => real.listModels(),
      // Exercise the actual adapter and SDK/REST accounting boundary in both
      // modes; only adapt the quote API's generate method to its streaming peer.
      async generate(input: ChatGenerateParams) {
        try { return await (stream ? real.generateStream(input, {}) : real.generate(input)); }
        catch (error) {
          stops.push(error);
          assert.equal(isControlPlanePreparationOnly(error), true, 'recognize the actual SDK cause chain only inside its captured quote');
          assert.equal(isControlPlanePreparationOnly(new Error('Unrelated failure')), false);
          throw error;
        }
      },
    };
    await runWithStandaloneAccounting(owner, async () => {
      const quote = await quoteSerializedRoutingRequest(quoted, { ...params, modelId: entry.model, onProviderSystemPrepared: async () => { auditWrites++; } });
      assert.ok(quote?.request_hash);
      assert.equal(quote.status, 'estimated');
      assert.equal(quote.endpoint, stream && entry.provider === 'google' ? entry.endpoint.replace(':generateContent', ':streamGenerateContent') : entry.endpoint);
      assert.equal(ordinalCount(), 0);
    });
    assert.equal(stops.length, 1, 'preparation ends the adapter immediately without a fallback or retry');
    assert.equal(isControlPlanePreparationOnly(stops[0]), false, 'an old sentinel cannot suppress diagnostics outside its capture');
    assert.equal(auditWrites, 0, 'a quote is not an executed-provider audit');
    assert.equal(transport.mock.callCount(), 0, 'no provider or database request');
    assert.equal(output.info.mock.callCount(), 0);
    assert.equal(output.warn.mock.callCount(), 0);
    assert.equal(output.error.mock.callCount(), 0);
  });

  test(`${label}: genuine HTTP failure still rejects and logs adapter diagnostics`, async t => {
    const output = logs(t);
    const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'Synthetic provider rejection', type: 'invalid_request_error', code: 'invalid_api_key' } }, { status: 400 }));
    const real = adapter(entry.provider);
    // The existing trusted orchestration path reaches only the local fake
    // transport. No financial ledger or external provider is contacted.
    await assert.rejects(runWithOrchestratorAccounting(() => stream ? real.generateStream({ ...params, modelId: entry.model }, {}) : real.generate({ ...params, modelId: entry.model })), error => {
      assert.equal(isControlPlanePreparationOnly(error), false);
      assert.equal((error as { status: number }).status, 400);
      return true;
    });
    assert.equal(transport.mock.callCount(), 1);
    if (entry.provider === 'openai') {
      assert.equal(output.info.mock.callCount(), 1, 'actual dispatch keeps its existing information log');
      assert.equal(output.warn.mock.callCount(), 1);
      const [message, detail] = output.warn.mock.calls[0].arguments;
      assert.equal(message, `[OpenAiProvider] ${stream ? 'streaming_attempt_failed' : 'attempt_failed'}`);
      assert.equal(detail.status, 400);
      assert.equal(detail.code, 'invalid_api_key');
      assert.equal(output.error.mock.callCount(), 0);
    } else {
      assert.equal(output.error.mock.callCount(), 1);
      assert.match(String(output.error.mock.calls[0].arguments[0]), /GoogleProvider.*HTTP 400/);
      assert.equal(output.warn.mock.callCount(), 0);
    }
  });
}

for (const name of ['openai', 'google'] as const) test(`${name}: capture scope alone cannot hide an error before serialized preparation`, async t => {
  const output = logs(t);
  const transport = t.mock.method(globalThis, 'fetch', async () => { throw Error('No network expected'); });
  const real = adapter(name);
  const failure = Object.assign(new Error('Synthetic pre-boundary failure'), { code: 'standalone_preparation_only' });
  await runWithStandaloneAccounting(owner, async () => {
    const ranked = await rankControlPlaneByActualCost([{ provider: real, modelId: name === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash' }], {
      ...params,
      async onProviderSystemPrepared() {
        assert.equal(isControlPlanePreparationOnly(failure), false, 'a matching code without a captured payload is not the preparation stop');
        throw failure;
      },
    }, PRICING_SNAPSHOT);
    assert.deepEqual(ranked, []);
    assert.equal(ordinalCount(), 0);
  });
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(name === 'openai' ? output.warn.mock.callCount() : output.error.mock.callCount(), 1);
});
