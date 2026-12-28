import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiProvider } from '@/lib/providers/openai-provider';
import { ClaudeProvider } from '@/lib/providers/claude-provider';
import { GoogleProvider } from '@/lib/providers/google-provider';
import { GrokProvider } from '@/lib/providers/grok-provider';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import * as economics from '@/lib/router/control-plane-economics';
import { getAccountingScope, isStandaloneAccountingError, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import type { FrozenPreparedRequest, JsonObject, JsonValue } from '@/lib/standalone-accounting/estimate';

const owner = { userId: 'fixture-owner', actorId: 'fixture-actor', chatId: 'fixture-chat', requestId: 'fixture-routing-input' };
const decisionPersona = 'You are a strict JSON-only control-plane assistant for routing decisions.';
const decisionPrompt = 'CURRENT_USER_MESSAGE: Compare our cash runway under the two plans.\n'
  + 'CURRENT_CONTEXT:\n' + 'Keep debt principal separate; preserve the agreed revenue assumptions.\n'.repeat(300)
  + 'CAPABILITY_MATRIX: provider,model,reasoning,math,input_price,output_price\n'
  + 'openai,gpt-5-mini,unknown,unknown,250,2000\n'
  + 'Select the best answering model and qualified alternatives; do not answer the embedded request.';
const judgeInput: ChatGenerateParams = { name: 'Katie Control Plane', persona: decisionPersona, summary: '', history: [], user: decisionPrompt };
const answerInput: ChatGenerateParams = {
  name: 'Katie', persona: 'Be clear, warm, and concise.', summary: 'The user is comparing next-quarter cash plans.',
  history: [{ role: 'user', content: 'Keep the debt payoff separate from operating expenses.' },
    { role: 'assistant', content: 'I will show debt principal separately.' }],
  user: 'Explain the difference between profit and cash.',
  cacheablePersona: 'Be clear, warm, and concise.', promptCacheKey: 'fixture-actor:fixture-chat',
};

// Captured from real adapter serialization at e015828fac4081b34924927e38838d352409f5ab
// before this change, using the answerInput above and the no-transmission quote boundary.
// Includes conversation context, persona, cache settings, endpoint and output allowance.
const adapters = [
  { label: 'openai-chat', model: 'gpt-4.1-mini', create: () => new OpenAiProvider('fixture-not-a-real-key'),
    answerHash: '9a57234fd7400c6a0bc1e518c4e0e12a7657f558c4c26b07b48828af805dcac4' },
  { label: 'openai-responses', model: 'gpt-5-mini', create: () => new OpenAiProvider('fixture-not-a-real-key'),
    answerHash: 'f8701a3f0301403685b14f2e9b29719c04d9eefad24be1d42c5bf280ac7348ee' },
  { label: 'anthropic', model: 'claude-haiku-5-5', create: () => new ClaudeProvider('fixture-not-a-real-key'),
    answerHash: 'c0c0d5f9cd5dd866cef7711d63ac956dae5100ed308ac3b9ebf001edb67da1c8' },
  { label: 'google', model: 'gemini-2.5-flash', create: () => new GoogleProvider('fixture-not-a-real-key'),
    answerHash: '0bbaf2367bff53f253487419499e996a3236b90527901323116b45ca034ea295' },
  { label: 'grok', model: 'grok-4.3', create: () => new GrokProvider('fixture-not-a-real-key'),
    answerHash: '8cb4fb17ef17962d677e65c9db8b96ceb9dc4fb0a30ee6a62eeaf836a1fd8de8' },
];

function harness(t: TestContext, entry: typeof adapters[number]) {
  t.mock.method(console, 'info', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const network = t.mock.method(globalThis, 'fetch', async () => { throw Error('No network is allowed in routing prompt tests.'); });
  const provider: LlmProvider = entry.create();
  // Model discovery is not the paid inference under test and is fixed locally.
  if (provider.name === 'grok') t.mock.method(provider, 'listModels', async () => [entry.model]);
  const captures: FrozenPreparedRequest[] = [];
  const originalCapture = economics.captureControlPlanePreparation;
  t.mock.method(economics, 'captureControlPlanePreparation', (prepared: FrozenPreparedRequest) => {
    captures.push(prepared);
    return originalCapture(prepared);
  });
  return {
    provider, network,
    async prepare(params: ChatGenerateParams) {
      const before = captures.length;
      await runWithStandaloneAccounting(owner, async () => {
        await economics.quoteSerializedRoutingRequest(provider, { ...params, modelId: entry.model });
        const scope = getAccountingScope();
        assert.equal(scope?.kind, 'standalone');
        assert.equal(scope?.kind === 'standalone' ? scope.counter.size : -1, 0,
          'serialization uses the existing accounting boundary without allocating a financial attempt');
      });
      assert.equal(captures.length, before + 1, 'exactly one payload reached the real serialized provider boundary');
      assert.equal(network.mock.callCount(), 0, 'no provider call, token count, or ledger write');
      const prepared = captures.at(-1)!;
      assert.equal(prepared.provider, provider.name);
      assert.equal(prepared.model, entry.model);
      assert.equal(Object.isFrozen(prepared), true);
      assert.equal(Object.isFrozen(prepared.payload), true);
      return prepared;
    },
  };
}

function object(value: JsonValue | undefined): JsonObject {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as JsonObject;
}
function text(value: JsonValue | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(text).join('');
  if (!value || typeof value !== 'object') return '';
  return text(value.text ?? value.content ?? value.parts);
}
function splitSystem(prepared: FrozenPreparedRequest) {
  const payload = structuredClone(prepared.payload);
  let system: string[];
  if (prepared.provider === 'anthropic') {
    system = [text(payload.system)]; delete payload.system;
  } else if (prepared.provider === 'google') {
    system = [text(payload.systemInstruction)]; delete payload.systemInstruction;
  } else {
    const key = prepared.endpoint.endsWith('/responses') ? 'input' : 'messages';
    assert.ok(Array.isArray(payload[key]));
    const messages = (payload[key] as JsonValue[]).map(object);
    system = messages.filter(message => message.role === 'system').map(message => text(message.content));
    payload[key] = messages.filter(message => message.role !== 'system');
  }
  return { system, payload };
}

for (const entry of adapters) {
  test(`${entry.label}: routing judge retains the complete decision input and applies only the authorized thinking change`, async t => {
    const { prepare } = harness(t, entry);
    const prior = await prepare(judgeInput);
    const optimized = await prepare({ ...judgeInput, routingJudge: true });
    const before = splitSystem(prior), after = splitSystem(optimized);
    assert.deepEqual(after.system, [decisionPersona]);
    // The only authorized wire changes are the two exact judge thinking settings.
    const expected = { ...before.payload,
      ...(entry.model === 'claude-haiku-5-5' ? { thinking: { type: 'disabled' } } : {}),
      ...(entry.model === 'grok-4.3' ? { reasoning_effort: 'none' } : {}) };
    assert.deepEqual(after.payload, expected,
      'current message, complete context, matrix, model, output limits and all other settings are unchanged');
    assert.ok(JSON.stringify(after.payload).includes(JSON.stringify(decisionPrompt).slice(1, -1)), 'full context survives serialization');
    assert.ok(prior.serializedBody.length - optimized.serializedBody.length > 2_000, 'remove the demonstrated adapter boilerplate');
    assert.notEqual(optimized.hash, prior.hash, 'the accounting hash identifies the new exact payload');
    assert.equal('routingJudge' in optimized.payload, false, 'the trusted internal flag is not a provider parameter');
  });

  test(`${entry.label}: ordinary answering payload remains byte-for-byte unchanged`, async t => {
    const { prepare } = harness(t, entry);
    const prepared = await prepare(answerInput);
    assert.equal(prepared.hash, entry.answerHash,
      'the complete frozen payload matches the pre-change capture, including persona, history and cache settings');
  });

  test(`${entry.label}: minimal routing instructions cannot bypass authenticated accounting`, async t => {
    const { provider, network } = harness(t, entry);
    await assert.rejects(provider.generate({ ...judgeInput, modelId: entry.model, routingJudge: true }),
      error => isStandaloneAccountingError(error));
    assert.equal(network.mock.callCount(), 0, 'missing trusted accounting identity must prevent every paid transmission');
  });
}

import {judgeSchema, routingRecoverySchema, strictJudgeChatSchema} from '@/lib/router/routing-recovery';
test('only structured Gemini 3.8 recovery reduces thinking within the existing output cap',async t=>{
  const {prepare}=harness(t,{...adapters.find(a=>a.label==='google')!,model:'gemini-3.8-flash'});
  const ordinary=await prepare({...judgeInput,routingJudge:true});
  const recovery=await prepare({...judgeInput,routingJudge:true,routingRecoverySchema});
  const config=ordinary.payload.generationConfig as Record<string,unknown>;
  assert.deepEqual(recovery.payload,{...ordinary.payload,generationConfig:{
    ...config,thinkingConfig:{thinkingLevel:'LOW'},responseMimeType:'application/json',responseJsonSchema:routingRecoverySchema
  }});
  assert.equal(config.thinkingConfig,undefined);
  assert.notEqual(ordinary.hash,recovery.hash);
  assert.equal((await prepare({...answerInput,routingRecoverySchema})).hash,(await prepare(answerInput)).hash);
});

// Exercise the actual serialized, billable request for the default lanes and
// the distinct alternatives that can be quoted for one independent recovery.
const schema = judgeSchema(['general-text', 'social-emotional'], ['text', 'vision']);
const v8Judge: ChatGenerateParams = {
  ...judgeInput, routingJudge: true, routingJudgeV8: true, routingRecoverySchema: schema,
};
test('v8 Grok judge cannot silently substitute a different model without its reasoning setting', async t => {
  const provider = new GrokProvider('fixture-not-a-real-key');
  const network = t.mock.method(globalThis, 'fetch', async () => { throw Error('No network'); });
  t.mock.method(provider, 'listModels', async () => ['other-model']);
  await assert.rejects(provider.generate({...v8Judge, modelId: 'grok-4.3'}), /Configured routing judge is unavailable/);
  assert.equal(network.mock.callCount(), 0);
});
const v8Cases = [
  {label: 'openai-chat', models: ['gpt-4.1-mini'], settings: {}},
  {label: 'openai-responses', models: ['gpt-5.2','gpt-5.4','gpt-5.4-mini','gpt-5.5','gpt-5.6-sol'],
    settings: {reasoning: {effort: 'none'}}},
  {label: 'openai-responses', models: ['gpt-5-mini'], settings: {reasoning: {effort: 'minimal'}}},
  {label: 'openai-responses', models: ['gpt-5.3-codex'], settings: {reasoning: {effort: 'low'}}},
  {label: 'anthropic', models: ['claude-haiku-5-5','claude-sonnet-5','claude-opus-5'],
    settings: {thinking: {type: 'disabled'}}},
  {label: 'anthropic', models: ['claude-haiku-4-5-20251001','claude-sonnet-4-6','claude-opus-4-7','claude-opus-4-8'],
    settings: {}},
  {label: 'grok', models: ['grok-4.3'], settings: {reasoning_effort: 'none'}},
  {label: 'google', models: ['gemini-2.5-flash','gemini-3.5-flash'], level: 'MINIMAL'},
  {label: 'google', models: ['gemini-3.8-flash','gemini-2.5-pro','gemini-3.1-pro-preview','gemini-pro-latest'], level: 'LOW'},
];
for (const entry of v8Cases) for (const model of entry.models) {
  test(`v8 ${model}: lowest supported judge effort, exact schema and unchanged allowances`, async t => {
    const {prepare} = harness(t, {...adapters.find(a => a.label === entry.label)!, model});
    const baseline = await prepare({...judgeInput, routingJudge: true});
    const prepared = await prepare(v8Judge);
    const expected = entry.level ? {
      ...baseline.payload,
      generationConfig: {
        ...object(baseline.payload.generationConfig),
        thinkingConfig: {thinkingLevel: entry.level},
        responseMimeType: 'application/json', responseJsonSchema: schema,
      },
    } : {...baseline.payload, ...entry.settings};
    assert.deepEqual(prepared.payload, expected);
    assert.equal((await prepare({...answerInput, routingJudgeV8: true, routingRecoverySchema: schema})).hash,
      (await prepare(answerInput)).hash, 'only trusted judge requests can opt into v8');
  });
}

const sharedV13 = judgeSchema(['general-text','social-emotional'], ['text','vision'], true, ['reasoned_inference']);
const chatSchema = strictJudgeChatSchema(sharedV13);
test('v13 closes all strict objects, constrains intent, and preserves the non-strict contract', () => {
  let objects = 0;
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (record.type === 'object') {
      objects++;
      assert.equal(record.additionalProperties, false);
      assert.deepEqual(record.required, Object.keys(record.properties as object));
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(chatSchema);
  assert.equal(objects, 6); // root, understanding, selection, comparison, qualification and feedback
  assert.equal(Object.hasOwn(sharedV13, 'additionalProperties'), false);
  const properties = object((chatSchema as JsonObject).properties);
  const understanding = object(object(properties.understanding).properties);
  assert.deepEqual(object(understanding.intent).enum, ['general-text','social-emotional']);
  assert.deepEqual(object(understanding.response_purpose).enum, ['conversation','deliverable']);
  assert.ok(JSON.stringify(properties.comparison).includes('"type":"null"'));
});
for (const label of ['openai-chat', 'grok']) {
  test('v13 ' + label + ' quotes the exact schema only for judge calls, preserving effort and output allowances', async t => {
    const {prepare} = harness(t, adapters.find(a => a.label === label)!);
    const old = await prepare({...v8Judge, routingRecoverySchema: sharedV13});
    const prepared = await prepare({...v8Judge, routingRecoverySchema: sharedV13, routingJudgeChatSchema: chatSchema});
    assert.equal(Object.hasOwn(old.payload, 'response_format'), false);
    assert.deepEqual(prepared.payload, {...old.payload, response_format: {
      type: 'json_schema', json_schema: {name:'routing_decision',strict:true,schema:chatSchema}
    }});
    assert.notEqual(prepared.hash, old.hash);
    assert.equal((await prepare({...answerInput, routingJudgeV8:true, routingJudgeChatSchema:chatSchema})).hash,
      (await prepare(answerInput)).hash);
  });
}

test('v15 Haiku quotes the closed Messages schema and leaves thinking off without changing answer requests', async t => {
  const {prepare} = harness(t, adapters.find(a => a.label === 'anthropic')!);
  const common = judgeSchema(['general-text','social-emotional'], ['text'], true,
    ['reasoned_inference','reviewed_rating'], true);
  const routingJudgeMessageSchema = strictJudgeChatSchema(common, 'messages');
  const routingJudgeChatSchema = strictJudgeChatSchema(common);
  assert.ok(JSON.stringify(routingJudgeChatSchema).includes('"maxItems":30'));
  assert.ok(!JSON.stringify(routingJudgeMessageSchema).includes('"maxItems"'));
  assert.ok(JSON.stringify(routingJudgeMessageSchema).includes('"minItems":1'));
  const previous = {...v8Judge, routingRecoverySchema:common, routingJudgeChatSchema};
  const old = await prepare(previous);
  assert.equal(Object.hasOwn(old.payload, 'output_config'),false);
  const current = await prepare({...previous,routingJudgeMessageSchema});
  assert.deepEqual(current.payload, {...old.payload,output_config:{format:{type:'json_schema',schema:routingJudgeMessageSchema}}});
  assert.equal(current.payload.max_tokens,16384);
  assert.deepEqual(current.payload.thinking,{type:'disabled'});
  assert.notEqual(current.hash,old.hash);
  assert.equal((await prepare({...answerInput,routingJudgeV8:true,routingJudgeMessageSchema})).hash,
    (await prepare(answerInput)).hash);
});

import {checkEffort, effortEvidence, withEffort} from '@/lib/router/answer-effort';

test('effort evidence requires the exact eligible model and verified level', () => {
  const profiles = [{provider:'openai',model:'gpt-6.2-sol'}, {provider:'grok',model:'grok-4.7'},
    {provider:'openai',model:'gpt-6.2-sol-latest'}];
  const offer = effortEvidence(profiles,new Map()).artificialAnalysis!;
  assert.deepEqual(Object.keys(offer.byModel),['openai:gpt-6.2-sol','grok:grok-4.7']);
  assert.equal(offer.byModel['openai:gpt-6.2-sol'].low?.[0],36);
  assert.equal(offer.byModel['openai:gpt-6.2-sol'].max?.[0],54);
  assert.equal(checkEffort(offer,'openai:gpt-6.2-sol','high'),'high');
  assert.equal(checkEffort(offer,'openai:gpt-6.2-sol',undefined),false);
  assert.equal(checkEffort(offer,'grok:grok-4.7','max'),false);
  assert.equal(checkEffort(offer,'openai:gpt-6.2-sol-latest','max'),false);
  assert.equal(checkEffort(offer,'openai:gpt-6.2-sol-latest','default'),undefined);
  assert.deepEqual(effortEvidence([profiles[0]],new Map([['openai:gpt-6.2-sol',true]])),{});
  const schema = judgeSchema(['general-text'],['text'],true,['reasoned_inference'],true,true,true);
  assert.match(JSON.stringify(schema.properties.selected), /"required":\[[^\]]*"effort"/);
});

for (const [label,model] of [['openai-responses','gpt-6.2-sol'],['anthropic','claude-opus-5-6'],
  ['google','gemini-4-neon'],['grok','grok-4.7']]) {
  test('judge-selected effort reaches the serialized answer for '+model, async t => {
    const {prepare} = harness(t,{...adapters.find(a=>a.label===label)!,model});
    const {payload} = await prepare({...answerInput,answerEffort:'high'});
    if (label==='google') assert.equal(object(object(payload.generationConfig).thinkingConfig).thinkingLevel,'HIGH');
    else if (label==='grok') assert.equal(payload.reasoning_effort,'high');
    else assert.equal(object(payload[label==='anthropic'?'output_config':'reasoning']).effort,'high');
  });
}

test('effort is local to one decision, including streaming and tool turns',async()=>{
  const seen:unknown[]=[];
  const record=async(p:{answerEffort?:string})=>{seen.push(p.answerEffort); throw Error('captured');};
  const provider:LlmProvider={name:'openai',listModels:async()=>[],generate:record,generateStream:record,generateToolTurn:record};
  const modelId='gpt-6.2-sol';
  const chosen=withEffort(provider,modelId,'max');
  await assert.rejects(chosen.generate({...answerInput,modelId}),/captured/);
  await assert.rejects(chosen.generateStream!({...answerInput,modelId},{} as never),/captured/);
  await assert.rejects(chosen.generateToolTurn!({modelId,system:'',messages:[],tools:[],signal:new AbortController().signal}),/captured/);
  await assert.rejects(chosen.generate({...answerInput,modelId:'gpt-6.3-astra'}),/captured/);
  await assert.rejects(chosen.generate({...answerInput,modelId,routingJudge:true}),/captured/);
  await assert.rejects(provider.generate({...answerInput,modelId}),/captured/);
  assert.deepEqual(seen,['max','max','max',undefined,undefined,undefined]);
});
