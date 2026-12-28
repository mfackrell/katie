import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import * as auth from '@/lib/standalone-accounting/auth';
import * as admin from '@/lib/data/supabase/admin';
import * as economics from '@/lib/router/control-plane-economics';
import * as evidence from '@/lib/router/observed-evidence';
import { chooseProvider } from '@/lib/router/master-router';
import { canonicalJson, type JsonValue } from '@/lib/standalone-accounting/estimate';
import { getAccountingScope, nextStandaloneAttempt, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import {
  executeStandaloneWorkflow, currentStandaloneWorkflow,
  standaloneRoutingDecisionContract, STANDALONE_ROUTING_CONTRACT_CHECKPOINT,
  type StandaloneRoutingDecisionContract,
} from '@/lib/standalone-accounting/workflow';
import type { LlmProvider, ChatGenerateParams } from '@/lib/providers/types';
import type { RegistryRoutingModel } from '@/lib/models/registry';

// The real workflow wrapper, router, parser and activity counter execute.
// Authentication and durable RPCs are in-memory fixtures; provider outputs are
// exact fixture responses, never paid inference or a live receipt replay claim.
const owner = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const chatId = '33333333-3333-4333-8333-333333333333';
const requestId = 'saved-contract-request';
const message = 'Rewrite the saved board memo, preserving its cash-flow assumptions.';
const original = { actorId, chatId, message, nested: { keep: ['exact', 'input'] } };
const marker = STANDALONE_ROUTING_CONTRACT_CHECKPOINT;
type Stored = {
  owner_id: string; actor_id: string; chat_id: string; request_id: string;
  request_hash: string; request_body: Record<string, unknown>; status: string;
  lease_token: string; created_at: string; checkpoints: Record<string, unknown>;
  expired?: boolean; result?: { body: string; status: number; headers: [string, string][] };
};
type RpcCall = { name: string; args: Record<string, unknown> };
const copy = <T>(value: T): T => structuredClone(value);
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value as JsonValue)).digest('hex');
function saved(checkpoints: Record<string, unknown> = {}, status = 'paused'): Stored {
  return { owner_id: owner, actor_id: actorId, chat_id: chatId, request_id: requestId,
    request_hash: digest(original), request_body: copy(original), status,
    lease_token: 'previous-fenced-lease', created_at: '2026-11-30T20:00:00.000Z',
    checkpoints: copy(checkpoints) };
}
function request(payload: Record<string, unknown> = original) {
  return new NextRequest('http://localhost/api/contract-test', { method: 'POST',
    headers: { 'x-request-id': requestId, 'content-type': 'application/json' },
    body: JSON.stringify(payload) });
}
const resume = { actorId, chatId, standaloneResume: true };

async function fixture<T>(initial: Stored | null, run: (store: {
  value: Stored | null; calls: RpcCall[]; authorized: boolean; checkpointFailure: boolean;
}) => Promise<T>): Promise<T> {
  const store = { value: copy(initial), calls: [] as RpcCall[], authorized: true, checkpointFailure: false };
  let leases = 0;
  const authorization = mock.method(auth, 'authorizeStandaloneCaller', async (_request: Pick<Request, 'headers'>, actor: string, chat: string) => {
    assert.equal(actor, actorId); assert.equal(chat, chatId);
    if (!store.authorized) throw new auth.StandaloneAuthorizationError('Fixture scope denied.');
    return owner;
  });
  const database = mock.method(admin, 'getSupabaseAdminClient', () => ({ rpc: async (name: string, args: Record<string, unknown>) => {
    store.calls.push({ name, args: copy(args) });
    assert.equal(args.p_owner, owner, 'every durable operation remains bound to the authenticated owner');
    assert.equal(args.p_request, requestId);
    const fail = (message: string) => ({ data: null, error: { message } });
    if (name === 'standalone_load_workflow') return { data: copy(store.value), error: null };
    if (name === 'standalone_claim_workflow') {
      if (store.value && (store.value.actor_id !== args.p_actor || store.value.chat_id !== args.p_chat ||
          store.value.request_hash !== args.p_hash || canonicalJson(store.value.request_body as JsonValue) !== canonicalJson(args.p_body as JsonValue)))
        return fail('STANDALONE_WORKFLOW_CONFLICT');
      if (!store.value) store.value = { ...saved(), request_body: copy(args.p_body as Record<string, unknown>),
        request_hash: String(args.p_hash), status: 'pending' };
      if (store.value.status === 'completed' || (store.value.status === 'running' && !store.value.expired))
        return { data: { ...copy(store.value), claimed: false }, error: null };
      if (store.value.status === 'paused' && args.p_resume !== true)
        return { data: { ...copy(store.value), claimed: false, blocked: 'resume_required' }, error: null };
      store.value.status = 'running'; store.value.expired = false;
      store.value.lease_token = `lease-${++leases}`;
      return { data: { ...copy(store.value), claimed: true }, error: null };
    }
    assert.ok(store.value, 'checkpoint and finish need an existing saved workflow');
    assert.equal(args.p_lease, store.value.lease_token, 'writes retain the current claim fence');
    if (name === 'standalone_checkpoint_workflow') {
      if (store.checkpointFailure) return fail('STANDALONE_WORKFLOW_LEASE_LOST');
      assert.equal(store.value.status, 'running');
      const key = String(args.p_key);
      if (Object.hasOwn(store.value.checkpoints, key) &&
          canonicalJson(store.value.checkpoints[key] as JsonValue) !== canonicalJson(args.p_value as JsonValue))
        return fail('STANDALONE_WORKFLOW_CHECKPOINT_CONFLICT');
      store.value.checkpoints[key] = copy(args.p_value);
      return { data: copy(args.p_value), error: null };
    }
    if (name === 'standalone_finish_workflow') {
      store.value.status = String(args.p_status);
      if (args.p_result) store.value.result = copy(args.p_result as NonNullable<Stored['result']>);
      return { data: copy(store.value), error: null };
    }
    throw new Error(`Unexpected fixture RPC ${name}`);
  } } as ReturnType<typeof admin.getSupabaseAdminClient>));
  try { return await run(store); }
  finally { database.mock.restore(); authorization.mock.restore(); }
}
const contractWrites = (calls: RpcCall[]) => calls.filter(call => call.name === 'standalone_checkpoint_workflow' && call.args.p_key === marker);

test('fresh work binds single-round routing before execution without changing original inputs or attempt ordinals', async () => {
  await fixture(null, async store => {
    const response = await executeStandaloneWorkflow(request(), original, async req => {
      assert.equal(standaloneRoutingDecisionContract(), 'single-round-four-judge-v17');
      assert.deepEqual(await req.json(), original);
      assert.equal(req.headers.get('x-request-id'), requestId);
      assert.equal(currentStandaloneWorkflow()?.workflow.request_hash, digest(original));
      assert.equal(nextStandaloneAttempt()?.attemptKey, 'chat:0', 'checkpoint binding is not a provider attempt');
      return new Response('ready');
    });
    assert.equal(await response.text(), 'ready');
    assert.deepEqual(store.value?.request_body, original);
    assert.equal(store.value?.request_hash, digest(original));
    assert.deepEqual(contractWrites(store.calls).map(call => call.args), [{ p_owner: owner, p_request: requestId,
      p_lease: 'lease-1', p_key: marker, p_value: 'single-round-four-judge-v17' }]);
    assert.equal(store.calls[0].name, 'standalone_load_workflow');
    assert.equal(store.calls[1].name, 'standalone_claim_workflow');
  });
});

test('new single-round work keeps its saved contract and exact original body across pause and resume', async () => {
  await fixture(null, async store => {
    let runs = 0;
    const execute = async (req: NextRequest) => {
      assert.deepEqual(await req.json(), original);
      assert.equal(standaloneRoutingDecisionContract(), 'single-round-four-judge-v17');
      assert.equal(nextStandaloneAttempt()?.attemptKey, 'chat:0', 'resume starts the same activity ordinal');
      runs++;
      return new Response(runs === 1 ? '{"type":"accounting_pause","code":"standalone_runpod_in_progress"}\n'
        : '{"type":"content","text":"saved response"}\n', { headers: { 'content-type': 'application/x-ndjson' } });
    };
    await (await executeStandaloneWorkflow(request(), original, execute)).text();
    assert.equal(store.value?.status, 'paused');
    await (await executeStandaloneWorkflow(request(resume), resume, execute)).text();
    assert.equal(store.value?.status, 'completed');
    assert.equal(runs, 2); assert.equal(contractWrites(store.calls).length, 1);
    for (const call of store.calls.filter(call => call.name === 'standalone_claim_workflow')) {
      assert.deepEqual(call.args.p_body, original); assert.equal(call.args.p_hash, digest(original));
    }
  });
});

for (const resumed of [true, false]) test(`pre-change ${resumed ? 'explicit resume' : 'expired-lease reclaim'} binds the legacy contract`, async () => {
  const initial = saved({ 'initial-context': { prior: 'retain unchanged' } }, resumed ? 'paused' : 'running');
  if (!resumed) initial.expired = true;
  await fixture(initial, async store => {
    const payload = resumed ? resume : original;
    await executeStandaloneWorkflow(request(payload), payload, async req => {
      assert.equal(standaloneRoutingDecisionContract(), 'two-stage-v1');
      assert.deepEqual(await req.json(), original);
      return new Response('legacy');
    });
    assert.deepEqual(store.value?.checkpoints, { 'initial-context': { prior: 'retain unchanged' }, [marker]: 'two-stage-v1' });
    assert.equal(store.value?.request_hash, initial.request_hash);
    assert.deepEqual(store.value?.request_body, initial.request_body);
    assert.equal(contractWrites(store.calls).length, 1);
  });
});

for (const contract of ['two-stage-v1', 'consolidated-four-judge-v1', 'single-round-four-judge-v2', 'single-round-four-judge-v3', 'single-round-four-judge-v5', 'single-round-four-judge-v6', 'single-round-four-judge-v7', 'single-round-four-judge-v8', 'single-round-four-judge-v9', 'single-round-four-judge-v10', 'single-round-four-judge-v11', 'single-round-four-judge-v12', 'single-round-four-judge-v13', 'single-round-four-judge-v14', 'single-round-four-judge-v15', 'single-round-four-judge-v16', 'single-round-four-judge-v17'] as const)
  for (const resumed of [true, false]) test(`saved ${contract} survives ${resumed ? 'explicit resume' : 'expired-lease reclaim'} without reinterpreting retained work`, async () => {
    const retained = { [marker]: contract, 'initial-context': { memo: 'frozen' },
      'routing-execution-decision:v1': { provider: 'grok', modelId: 'grok-4.3', source: 'retained-fixture' } };
    const current = saved(retained, resumed ? 'paused' : 'running');
    if (!resumed) current.expired = true;
    await fixture(current, async store => {
      const body = resumed ? resume : original;
      await executeStandaloneWorkflow(request(body), body, async req => {
        assert.equal(standaloneRoutingDecisionContract(), contract);
        assert.deepEqual(await req.json(), original);
        assert.deepEqual(currentStandaloneWorkflow()?.workflow.checkpoints, retained);
        assert.equal(nextStandaloneAttempt()?.attemptKey, 'chat:0', 'contract preservation consumes no paid attempt ordinal');
        return new Response('retained');
      });
      assert.equal(contractWrites(store.calls).length, 0);
      assert.deepEqual(store.value?.checkpoints, retained);
      assert.deepEqual(store.value?.request_body, current.request_body);
      assert.equal(store.value?.request_hash, current.request_hash);
    });
  });

test('completed legacy replies are returned byte-for-byte without binding a new contract', async () => {
  const completed = saved({}, 'completed');
  completed.result = { body: 'exact previous reply\n', status: 201, headers: [['x-original', 'saved']] };
  await fixture(completed, async store => {
    const result = await executeStandaloneWorkflow(request(resume), resume, async () => { assert.fail('Completed work must not run.'); });
    assert.equal(result.status, 201); assert.equal(result.headers.get('x-original'), 'saved');
    assert.equal(await result.text(), completed.result!.body);
    assert.equal(contractWrites(store.calls).length, 0); assert.deepEqual(store.value?.checkpoints, {});
  });
});

test('unsupported saved versions and failed checkpoint persistence stop before application or provider execution', async () => {
  for (const value of [null, false, 2, 'future-contract', { contract: 'consolidated-four-judge-v1' }]) {
    await fixture(saved({ [marker]: value }), async store => {
      let executed = false;
      await assert.rejects(executeStandaloneWorkflow(request(resume), resume, async () => {
        executed = true; return new Response('must not execute');
      }), { code: 'standalone_routing_contract_unavailable' });
      assert.equal(executed, false); assert.equal(contractWrites(store.calls).length, 0);
      assert.deepEqual(store.value?.checkpoints[marker], value);
    });
  }
  await fixture(null, async store => {
    store.checkpointFailure = true;
    await assert.rejects(executeStandaloneWorkflow(request(), original, async () => {
      assert.fail('A missing durable contract must stop application work.');
    }), /LEASE_LOST/);
    assert.equal(Object.hasOwn(store.value!.checkpoints, marker), false);
  });
});

test('untrusted request fields cannot pick the server-owned contract or alter a saved workflow', async () => {
  const forged = { ...original, [marker]: 'two-stage-v1', routingDecisionContract: 'two-stage-v1' };
  await fixture(null, async store => {
    await executeStandaloneWorkflow(request(forged), forged, async req => {
      assert.deepEqual(await req.json(), forged, 'ordinary payload contents are preserved, not rewritten');
      assert.equal(standaloneRoutingDecisionContract(), 'single-round-four-judge-v17'); return new Response('new');
    });
    assert.equal(store.value?.request_hash, digest(forged));
  });
  await fixture(saved(), async store => {
    store.authorized = false;
    await assert.rejects(executeStandaloneWorkflow(request(resume), resume, async () => { assert.fail('Unauthorized execution'); }),
      { code: 'standalone_authorization_denied' });
    assert.equal(store.calls.length, 0);
  });
  await fixture(saved(), async store => {
    await assert.rejects(executeStandaloneWorkflow(request(forged), forged, async () => { assert.fail('Changed-body execution'); }), /WORKFLOW_CONFLICT/);
    assert.equal(contractWrites(store.calls).length, 0); assert.deepEqual(store.value?.checkpoints, {});
  });
  const otherChat = saved(); otherChat.chat_id = '44444444-4444-4444-8444-444444444444';
  await fixture(otherChat, async store => {
    await assert.rejects(executeStandaloneWorkflow(request(resume), resume, async () => { assert.fail('Cross-chat resume'); }),
      { code: 'standalone_resume_denied' });
    assert.equal(store.calls.length, 1); assert.equal(contractWrites(store.calls).length, 0);
  });
});

test('duplicate fenced requests cannot initialize a second contract or execute twice', async () => {
  await fixture(null, async store => {
    let executed = 0; let release!: () => void; let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const execute = async () => { executed++; entered(); await gate; return new Response('first'); };
    const first = executeStandaloneWorkflow(request(), original, execute);
    await started;
    try {
      const duplicate = await executeStandaloneWorkflow(request(), original, execute);
      assert.equal(duplicate.status, 202); assert.equal(executed, 1);
      assert.equal(contractWrites(store.calls).length, 1);
    } finally { release(); await first; }
  });
});

test('direct scoped routing without an actual saved workflow defaults to the new contract', () => {
  assert.equal(standaloneRoutingDecisionContract(), 'single-round-four-judge-v17');
  runWithStandaloneAccounting({ userId: owner, actorId, chatId, requestId, resumed: true }, () => {
    assert.equal(currentStandaloneWorkflow(), undefined);
    assert.equal(standaloneRoutingDecisionContract(), 'single-round-four-judge-v17');
  });
});

const inventory = { openai: ['gpt-5.4', 'gpt-4o-mini'], anthropic: ['claude-sonnet-4-6'],
  google: ['gemini-2.5-flash'], grok: ['grok-4.3','grok-4.7'] } as const;
function snapshot(): Map<LlmProvider['name'], RegistryRoutingModel[]> {
  return new Map(Object.entries(inventory).map(([provider, models]) => [provider as LlmProvider['name'], models.map(model => ({
    provider_name: provider, model_id: model, pricing_status: 'verified', capability_status: 'verified',
    routing_eligibility: 'verified', confidence_tier: 'high', confidence_score: 1,
    supports_text: true, supports_vision: false, supports_video: false,
    supports_web_search: provider === 'grok', supports_image_generation: false,
    reasoning_tier: 'high', speed_tier: 'fast', cost_tier: null,
    pricing_input_per_1m: null, pricing_output_per_1m: null,
  } as RegistryRoutingModel))]));
}
const classified = {
  intent: 'rewrite', complexity: 'high', response_purpose: 'deliverable', provider_refusal_risk: 'low',
  primary_objective: 'Rewrite the saved board memo.', objective_evidence: [message],
  context_influence: 'Retain the existing memo and its financial assumptions.',
  quality_requirements: 'Preserve the cash-flow assumptions, accuracy, and board-ready prose.',
  selection_justification: 'The current request requires a careful revision of an existing board memo.',
};
const selection = {
  selected: { provider: 'grok', model: 'grok-4.3' },
  selection_justification: 'Eligible text capabilities support this revision; comparative output quality is unverified.',
  alternatives: [{ provider: 'openai', model: 'gpt-4o-mini', why_not_selected: 'Equivalent quality for this specific revision is unverified.' }],
  quality_qualification: {
    required_quality: 'Preserve the cash-flow assumptions, accuracy, and board-ready prose.',
    selected_fit: 'The selected text-capable model can attempt the stated revision.',
    evidence_basis_kind: 'reasoned_inference', evidence_basis: 'Factual text capability supports a provisional selection.',
    comparative_uncertainty: 'Task-specific comparative response quality is unknown.',
    cost_after_qualification: 'Actual request cost remains unknown; unit tariffs alone do not establish final expense.',
  },
};
type Captured = { key: string; provider: string; model: string; params: Omit<ChatGenerateParams, 'signal'> };
async function routedFixture(savedContract: StandaloneRoutingDecisionContract | null): Promise<Captured[]> {
  const legacy = savedContract === 'two-stage-v1';
  const calls: Captured[] = [];
  const rank = mock.method(economics, 'rankControlPlaneByActualCost', async (candidates: unknown[]) => candidates);
  const observed = mock.method(evidence, 'resolveRoutingEvidence', async () => ({ overhead: { status: 'unknown' }, candidates: {} }));
  const providers = Object.entries(inventory).map(([name, models]) => ({ name, listModels: async () => [...models],
    generate: async (params: ChatGenerateParams) => {
      const attempt = nextStandaloneAttempt(); assert.ok(attempt);
      const { signal: _signal, ...stableParams } = params;
      calls.push({ key: attempt.attemptKey, provider: name, model: params.modelId!, params: stableParams });
      const isClassifier = attempt.attemptKey === 'control_plane_intent-classification:0';
      assert.ok(isClassifier && legacy || /^control_plane_routing-rerank_judge_[0-3]:0$/.test(attempt.attemptKey),
        'only the original exact activity keys may consume fixture responses');
      const output = isClassifier ? classified : legacy ? selection : { ...selection, understanding: { ...classified,
        response_constraints: 'Preserve the saved assumptions without unsupported claims.', required_capabilities: ['text'] } };
      const vote = savedContract ? output : {...output, selected:{provider:'grok',model:'grok-4.7',
        effort:attempt.attemptKey.endsWith('_0:0')?'max':attempt.attemptKey.endsWith('_1:0')?'low':'high'}};
      return { text: JSON.stringify(vote), provider: name, model: params.modelId! };
    } } as LlmProvider));
  try {
    const initial = legacy ? saved({ 'initial-context': { memo: 'frozen' } })
      : savedContract ? saved({ [marker]: savedContract }) : null;
    await fixture(initial, async store => {
      const body = initial ? resume : original;
      await executeStandaloneWorkflow(request(body), body, async req => {
        assert.deepEqual(await req.json(), original);
        const scope = getAccountingScope(); assert.equal(scope?.kind, 'standalone');
        if (scope?.kind === 'standalone') assert.equal(scope.context.resumed, Boolean(initial));
        const decision = await chooseProvider(message, 'Actor voice: precise. Saved memo: preserve its financial assumptions.', providers,
          { modelRegistrySnapshot: snapshot(), routing_mode: 'best_value' });
        assert.equal(decision.explainer?.selected_source, 'llm-primary');
        assert.equal(decision.provider.name, selection.selected.provider); assert.equal(decision.modelId, savedContract ? selection.selected.model : 'grok-4.7');
        assert.equal(decision.answerEffort, savedContract ? undefined : 'high');
        assert.equal(decision.resolvedIntent.intent, classified.intent);
        assert.equal(decision.resolvedIntent.complexity, classified.complexity);
        assert.equal(decision.authority, 'llm');
        return new Response('routed');
      });
      assert.equal(store.value?.checkpoints[marker], savedContract ?? 'single-round-four-judge-v17');
    });
    return calls;
  } finally { observed.mock.restore(); rank.mock.restore(); }
}

test('pre-change saved responses use the original classifier plus selection-only four-judge contract', async () => {
  const calls = await routedFixture('two-stage-v1');
  assert.equal(calls.length, 5);
  assert.equal(calls[0].key, 'control_plane_intent-classification:0');
  assert.match(calls[0].params.user, /CURRENT_USER_MESSAGE:/);
  const judges = calls.slice(1);
  assert.equal(new Set(judges.map(call => call.params.user)).size, 1);
  assert.deepEqual(judges.map(call => call.key).sort(), Array.from({ length: 4 }, (_, i) => `control_plane_routing-rerank_judge_${i}:0`));
  for (const call of judges) {
    assert.doesNotMatch(call.params.user, /CONSOLIDATED DECISION:/);
    assert.match(call.params.user, /FIRST preserve the user's actual objective from the current message and first-stage evidence/);
    const input = JSON.parse(call.params.user.slice(call.params.user.lastIndexOf('\n\n') + 2));
    assert.equal(input.intent, 'rewrite'); assert.equal(input.understanding.intent, 'rewrite');
  }
});

for (const contract of [null, 'consolidated-four-judge-v1', 'single-round-four-judge-v2', 'single-round-four-judge-v3', 'single-round-four-judge-v5', 'single-round-four-judge-v6', 'single-round-four-judge-v7', 'single-round-four-judge-v8', 'single-round-four-judge-v9', 'single-round-four-judge-v10', 'single-round-four-judge-v11', 'single-round-four-judge-v12', 'single-round-four-judge-v13', 'single-round-four-judge-v14', 'single-round-four-judge-v15', 'single-round-four-judge-v16'] as const)
test(`${contract ? 'saved ' + contract : 'fresh single-round work'} uses four joint judgments without allocating the old classifier key`, async () => {
  const calls = await routedFixture(contract);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(call => call.key).sort(), Array.from({ length: 4 }, (_, i) => `control_plane_routing-rerank_judge_${i}:0`));
  for (const call of calls) {
    assert.match(call.params.user, contract === 'consolidated-four-judge-v1'
      ? /CONSOLIDATED DECISION:/ : /ONE judgment/);
    const input = JSON.parse(call.params.user.slice(call.params.user.lastIndexOf('\n\n') + 2));
    assert.equal(Boolean(input.candidate_matrix.artificialAnalysis), !contract);
    if (!contract) {
      assert.equal(input.candidate_matrix.artificialAnalysis.byModel['grok:grok-4.7'].high[0],34);
      assert.ok(call.params.user.includes('selected.effort'));
    }
    assert.equal(Object.hasOwn(input, 'intent'), false); assert.equal(Object.hasOwn(input, 'understanding'), false);
    assert.equal(Boolean(call.params.routingJudgeChatSchema), !contract || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16');
    assert.equal(Boolean(call.params.routingJudgeMessageSchema), !contract || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16');
    const typed = !contract || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16';
    assert.equal(call.params.user.includes('Choose exactly one quality_qualification.purpose.'), typed);
    const scoped = !contract || contract === 'single-round-four-judge-v10' || contract === 'single-round-four-judge-v11' || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16';
    assert.equal(Object.hasOwn(input, 'response_purpose_rules'), scoped);
    assert.equal(call.params.user.includes('AVAILABLE SOURCES:'), !contract || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16');
    if (!contract || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16') {
      assert.deepEqual(input.response_purpose_rules.deliverable.allowed_evidence_basis_kinds,
        ['reasoned_inference', 'documented_capability']);
    }
    if (scoped) {
      if (typed) {
        assert.deepEqual(input.response_purpose_rules.deliverable.purpose, {deliverable:'reasoned_inference'});
        assert.equal(input.response_purpose_rules.deliverable.rating_evidence, undefined);
      } else {
        assert.deepEqual(input.response_purpose_rules.deliverable.material_dimensions, []);
        assert.deepEqual(input.response_purpose_rules.deliverable.rating_evidence, []);
      }
      const allowed = input.response_purpose_rules.deliverable.allowed_evidence_basis_kinds;
      if (!contract || contract === 'single-round-four-judge-v11' || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16') {
        assert.ok(allowed.includes('reasoned_inference') && !allowed.includes('reviewed_rating'));
      } else assert.equal(allowed, undefined);
      assert.match(input.response_purpose_rules.conversation, /selected model/);
      assert.match(input.response_purpose_rules.selection_justification, /quality only/);
      assert.equal(Object.keys(input).at(-1), 'prompt');
    }
    assert.equal(call.params.user.includes('COMPARISON REQUIRED:'), !contract || contract === 'single-round-four-judge-v9' || contract === 'single-round-four-judge-v10' || contract === 'single-round-four-judge-v11' || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16');
    assert.equal(call.params.user.includes('RATING REFERENCES:'), !contract || contract === 'single-round-four-judge-v7' || contract === 'single-round-four-judge-v8' || contract === 'single-round-four-judge-v9' || contract === 'single-round-four-judge-v10' || contract === 'single-round-four-judge-v11' || contract === 'single-round-four-judge-v12' || contract === 'single-round-four-judge-v13' || contract === 'single-round-four-judge-v14' || contract === 'single-round-four-judge-v15' || contract === 'single-round-four-judge-v16',
      'saved requests preserve the original judge instructions');
    assert.equal(call.params.user.includes('quality_qualified'), contract !== 'consolidated-four-judge-v1',
      'only the new contract requests explicitly qualified recovery alternatives');
  }
});

// Offline replay of demonstrated failure shapes, not a claim of new model votes.
import { routingJudgmentFactValidator } from '../lib/router/routing-judgment-facts';
import type { RoutingCapabilityMatrix } from '../lib/router/capability-matrix';
test('cost-led conversational vote requires relevant measured quality on both candidates',()=>{
  const matrix=(known:boolean)=>({version:'routing-capability-matrix-v2',providers:['openai','anthropic'],columns:['provider_index','model','facts_index','prices','ratings'],facts:[[]],ratingColumns:[['conversational_intelligence'],['reasoning_depth']],rows:[[0,'fixture-a',0,[1,1],[[known?3:'-',9],0]],[1,'fixture-b',0,[2,2],[[known?8:'-',9],0]]]}) as unknown as RoutingCapabilityMatrix;
  const vote={selected:{provider:'openai',model:'fixture-a'},selection_justification:'Low complexity and low cost make this adequate.',quality_qualification:{selected_fit:'Text support is available.',evidence_basis:'Reasoning depth is known.',cost_after_qualification:'Selected is cheaper.'},alternatives:[{provider:'anthropic',model:'fixture-b',quality_qualified:true}]};
  assert.equal(routingJudgmentFactValidator(matrix(false)).conversationTradeoffSupported(vote),false);
  assert.equal(routingJudgmentFactValidator(matrix(true)).conversationTradeoffSupported(vote),false);
  const uncertain={...vote,selection_justification:'Provisional quality-first fit.',quality_qualification:{...vote.quality_qualification,cost_after_qualification:'Cost not used; quality unverified.'}};
  assert.equal(routingJudgmentFactValidator(matrix(false)).conversationTradeoffSupported(uncertain),true);
  const evidence={...vote,quality_qualification:{...vote.quality_qualification,selected_fit:'Compare conversational intelligence on the specific task.',evidence_basis:'Conversational intelligence measured in the same task scope.'}};
  assert.equal(routingJudgmentFactValidator(matrix(true)).conversationTradeoffSupported(evidence),true);
  assert.equal(routingJudgmentFactValidator(matrix(false)).conversationTradeoffSupported(evidence),false);
});
