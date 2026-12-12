import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import * as economics from '@/lib/router/control-plane-economics';
import * as observedEvidence from '@/lib/router/observed-evidence';
import { getAccountingScope, runWithStandaloneAccounting } from '@/lib/standalone-accounting/context';
import { chooseProvider, type ResolvedRoutingIntent } from '@/lib/router/master-router';
import type { RequestIntent } from '@/lib/router/model-intent';
import type { RegistryRoutingModel } from '@/lib/models/registry';
import type { ChatGenerateParams, LlmProvider } from '@/lib/providers/types';
import type { RoutingCapabilityMatrix } from '@/lib/router/capability-matrix';

// All inference and evidence reads are fixtures. The real master router, shared
// judge parser, capability filters, reconciliation, and matrix serializer run.
const owner = { userId: 'consolidated-owner', actorId: 'consolidated-actor',
  chatId: 'consolidated-chat', requestId: 'consolidated-request' };
type Provider = LlmProvider['name'];
type Choice = { provider: Provider; model: string };
type Capability = 'text' | 'vision' | 'video' | 'web_search' | 'image_generation';
const inventory: Record<Provider, string[]> = {
  openai: ['gpt-5.4', 'gpt-4o-mini', 'gpt-image-1', 'unpriced-contract-fixture'],
  anthropic: ['claude-sonnet-4-6'],
  google: ['gemini-2.5-flash'],
  grok: ['grok-4.3'],
};
const choice = (provider: Provider, index = 0): Choice => ({ provider, model: inventory[provider][index] });
const unknownPrice = choice('openai', 3);

function registry(): Map<Provider, RegistryRoutingModel[]> {
  return new Map(Object.entries(inventory).map(([provider, models]) => [provider as Provider,
    models.map(model => ({
      provider_name: provider, model_id: model,
      pricing_status: model === unknownPrice.model ? 'missing' : 'verified',
      capability_status: 'verified', routing_eligibility: 'verified',
      confidence_tier: 'high', confidence_score: 1,
      supports_text: model !== inventory.openai[2],
      supports_vision: model !== inventory.openai[1],
      supports_video: provider === 'google', supports_web_search: provider === 'grok',
      supports_image_generation: model === inventory.openai[2],
      reasoning_tier: 'high', speed_tier: 'fast', cost_tier: null,
      pricing_input_per_1m: null, pricing_output_per_1m: null,
    } as RegistryRoutingModel))]));
}

function understanding(message: string, intent: RequestIntent = 'general-text', overrides: Record<string, unknown> = {}) {
  return {
    intent, complexity: 'medium', response_purpose: 'deliverable', provider_refusal_risk: 'low',
    primary_objective: `Address the current ${intent} objective.`,
    objective_evidence: [message],
    context_influence: 'Use the supplied conversation only where relevant to the current request.',
    quality_requirements: 'Preserve the requested rigor, wording constraints, and tone; disclose uncertainty.',
    response_constraints: 'Respect the current request and avoid unsupported claims.',
    required_capabilities: ['text'] as Capability[],
    ...overrides,
  };
}

const qualification = {
  required_quality: 'Maintain the current objective, continuity, requested rigor, and tone.',
  selected_fit: 'The fixture capabilities support the stated requirements; comparative quality is unverified.',
  evidence_basis_kind: 'reasoned_inference',
  evidence_basis: 'Capability facts support a provisional choice, with no verified comparative response outcomes.',
  comparative_uncertainty: 'Comparative response quality and total request cost remain unknown.',
  cost_after_qualification: 'Compare available unit tariffs only after quality qualification. Output, cache, retries, and total cost are unknown.',
};

function judgment(message: string, selected: Choice, intent: RequestIntent = 'general-text',
  understandingOverrides: Record<string, unknown> = {}) {
  const alternative = selected.provider === 'openai' ? choice('google') : choice('openai');
  return {
    understanding: understanding(message, intent, understandingOverrides),
    selected,
    selection_justification: 'The selected fixture capabilities meet this request; actual comparative quality is uncertain.',
    alternatives: [{ ...alternative,
      why_not_selected: 'Task-specific response quality is unverified for this eligible alternative.' }],
    quality_qualification: { ...qualification },
  };
}

type Call = { provider: Provider; model: string; input: string; activity: string | undefined; routingJudge?: true };
type RouteOptions = NonNullable<Parameters<typeof chooseProvider>[3]>;
type TestConfig = {
  message?: string;
  context?: string;
  options?: RouteOptions;
  snapshot?: Map<Provider, RegistryRoutingModel[]>;
  evidence?: observedEvidence.RoutingEvidence;
  calls?: Call[];
  output: (call: Call) => unknown | Promise<unknown>;
};

async function route(config: TestConfig) {
  const calls = config.calls ?? [];
  const rank = mock.method(economics, 'rankControlPlaneByActualCost', async (candidates: unknown[]) => candidates);
  const evidence = mock.method(observedEvidence, 'resolveRoutingEvidence', async () =>
    config.evidence ?? { overhead: { status: 'unknown' }, candidates: {} });
  const providers = (Object.keys(inventory) as Provider[]).map(provider => ({
    name: provider, listModels: async () => [...inventory[provider]],
    generate: async (params: ChatGenerateParams) => {
      const scope = getAccountingScope();
      assert.equal(scope?.kind, 'standalone', 'judge calls must remain in the authenticated owner scope');
      const call: Call = { provider, model: params.modelId!, input: params.user,
        activity: scope?.kind === 'standalone' ? scope.context.activity : undefined,
        routingJudge: params.routingJudge };
      calls.push(call);
      const output = await config.output(call);
      return { text: typeof output === 'string' ? output : JSON.stringify(output), provider, model: params.modelId! };
    },
  } satisfies LlmProvider));
  try {
    const result = await runWithStandaloneAccounting(owner, () => chooseProvider(
      config.message ?? 'Help me with the current request.', config.context ?? '', providers,
      { modelRegistrySnapshot: config.snapshot ?? registry(), routing_mode: 'best_value', ...config.options },
    ));
    return { result, calls };
  } finally {
    evidence.mock.restore();
    rank.mock.restore();
  }
}

function payload(call: Call): Record<string, unknown> & { candidate_matrix: RoutingCapabilityMatrix } {
  return JSON.parse(call.input.slice(call.input.lastIndexOf('\n\n') + 2));
}

function assertFourCalls(calls: Call[]) {
  assert.equal(calls.length, 4, 'one concurrent stage has four one-shot judges and no fifth classifier');
  assert.ok(calls.every(call => call.routingJudge === true), 'all four judge adapters must receive the minimal control-plane system contract');
  assert.deepEqual(calls.map(call => call.provider).sort(), Object.keys(inventory).sort());
  assert.equal(new Set(calls.map(call => call.input)).size, 1, 'all judges receive the same complete input');
  assert.equal(new Set(calls.map(call => call.activity)).size, 4, 'judge attempts need independent durable activity identities');
}

for (const mode of ['best_answer', 'best_value'] as const) {
  test(`${mode}: four judgments start concurrently without preclassification or candidate preparation`, async () => {
    const message = 'Continue the board memo, keeping the cash-flow analysis precise.';
    const calls: Call[] = [];
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let allStarted!: () => void;
    const started = new Promise<void>(resolve => { allStarted = resolve; });
    let requestPreparations = 0;
    const selected = choice(mode === 'best_answer' ? 'grok' : 'google');
    const running = route({ message, calls,
      context: 'Actor: warm, direct. Prior task: reconcile cash flow and preserve board-memo continuity.',
      options: { routing_mode: mode, decisionCandidatesPerProvider: 1,
        routingRequestParams: async () => {
          requestPreparations++;
          throw new Error('Classification-dependent generation preparation occurred before selection.');
        } },
      output: async () => {
        if (calls.length === 4) allStarted();
        await barrier;
        return judgment(message, selected, 'rewrite', { complexity: 'high' });
      },
    });
    // Attach the rejection handler before waiting on the launch barrier.
    void running.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([started, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('All four judges must start before any completes.')), 2000);
      })]);
      assert.equal(requestPreparations, 0);
      release();
      const { result } = await running;
      assertFourCalls(calls);
      assert.equal(requestPreparations, 0, 'model selection must not populate the app’s memoized generation context');
      for (const call of calls) {
        const input = payload(call);
        assert.equal(input.routing_mode, mode);
        assert.equal(Object.hasOwn(input, 'intent'), false, 'there is no authoritative intent before the shared decision');
        assert.equal(Object.hasOwn(input, 'understanding'), false, 'there is no provisional understanding to bias the judges');
        assert.match(String(input.conversation_context), /cash flow|board-memo/);
        assert.ok(input.candidate_matrix.rows.length > 4, 'provider shortlist settings must not hide eligible candidates');
        assert.doesNotMatch(JSON.stringify(input), /prior_score|score_breakdown|providerBoosts|preference_profile/);
      }
      assert.equal(result.explainer?.selected_source, 'llm-primary');
      assert.deepEqual({ provider: result.provider.name, model: result.modelId }, selected);
      assert.equal(result.resolvedIntent.intent, 'rewrite');
      assert.equal(result.resolvedIntent.complexity, 'high');
      assert.equal(result.resolvedIntent.responsePurpose, 'deliverable');
      assert.deepEqual(result.resolvedIntent.decisionEvidence?.objective_evidence, [message]);
      assert.ok(calls.some(call => call.provider === result.resolvedIntent.decisionEvidence?.classification_provider &&
        call.model === result.resolvedIntent.decisionEvidence?.classification_model), 'understanding provenance identifies an actual deciding judge');
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await running.catch(() => undefined);
    }
  });
}

test('same model with incompatible understandings does not acquire false agreement', async () => {
  const message = 'Help me reply carefully, using our previous conversation.';
  const split = choice('anthropic');
  const coherent = choice('google');
  const { result, calls } = await route({ message, output: call =>
    call.provider === 'openai' ? judgment(message, split, 'code-generation') :
    call.provider === 'anthropic' ? judgment(message, split, 'rewrite') :
    {
      ...judgment(message, coherent, 'social-emotional', { response_purpose: 'conversation' }),
      quality_qualification: {...qualification, cost_after_qualification:'not_used',
        material_dimensions:['conversational_intelligence','contextual_continuity'],rating_evidence:[]},
    },
  });
  assertFourCalls(calls);
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, coherent,
    'two coherent judgments outweigh one coding and one rewriting judgment for another model');
  assert.equal(result.resolvedIntent.intent, 'social-emotional');
  assert.equal(result.resolvedIntent.responsePurpose, 'conversation');
  assert.equal(result.resolvedIntent.decisionEvidence?.primary_objective, 'Address the current social-emotional objective.');
});

test('eligible model choices remain judge-owned across every provider', async () => {
  for (const provider of Object.keys(inventory) as Provider[]) {
    const message = `Evaluate the fixture for provider ${provider}.`;
    const selected = choice(provider);
    const { result, calls } = await route({ message, output: () => judgment(message, selected) });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary');
    assert.deepEqual({ provider: result.provider.name, model: result.modelId }, selected);
  }
});

test('an unaccepted intent hint cannot narrow the model pool before the joint decision', async () => {
  const message = 'The variable newsSummary broke the joke in my poem; polish the wording.';
  const selected = choice('anthropic');
  const { result, calls } = await route({ message, options: { routingHints: [{
    hintIntent: 'web-search', hintSource: 'heuristic', hintConfidence: 0.9,
    note: 'A misleading keyword is a hint, not accepted current-task intent.',
  }] }, output: () => judgment(message, selected, 'rewrite') });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.equal(result.resolvedIntent.intent, 'rewrite');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, selected);
});

test('all invalid judgments stop without inventing a qualified model or another paid stage', async () => {
  const calls: Call[] = [];
  await assert.rejects(route({calls, output: () => ({ selected: choice('grok') }) }), {
    name: 'NoQualifiedRoutingDecisionError',
  });
  assertFourCalls(calls);
});

test('a compared model is not a qualified recovery model without an explicit original qualification', async () => {
  const message = 'Give a careful answer with the required reasoning.';
  const selected = choice('google');
  const {result, calls} = await route({message, output: () => judgment(message, selected)});
  assertFourCalls(calls);
  assert.deepEqual(result.qualifiedAlternatives, []);
  assert.deepEqual(result.fallbackChain, [], 'all inventory and merely compared candidates are excluded');
});

test('qualified original alternatives retain provenance and cannot admit rejected or incompatible judgments', async () => {
  const message = 'Explain this clearly without weakening the substantive analysis.';
  const selected = choice('google'), acceptedOther = choice('grok'), explicitlyQualified = choice('openai');
  const rejected = choice('anthropic'), unsuitable = choice('openai', 1);
  const {result, calls} = await route({message, output: call => {
    if (call.provider === 'anthropic') return judgment(message, rejected, 'code-generation');
    const output = judgment(message, call.provider === 'grok' ? acceptedOther : selected);
    Object.assign(output, {alternatives: [
      {...explicitlyQualified, why_not_selected: 'No verified superiority over the selected candidate.',
        quality_qualified: true, qualification_reason: 'It can meet the same analytical requirements; comparative outcomes are unknown.'},
      {...unsuitable, why_not_selected: 'Evidence does not establish the required analytical quality.',
        quality_qualified: false, qualification_reason: 'Adequate response quality has not been established.'},
    ]});
    return output;
  }});
  assertFourCalls(calls);
  assert.equal(result.provider.name, selected.provider);
  assert.deepEqual(result.qualifiedAlternatives?.map(row => ({provider: row.provider.name, model: row.modelId})),
    [acceptedOther, explicitlyQualified]);
  assert.ok(result.qualifiedAlternatives?.every(row => row.qualification && row.judges.length));
  assert.deepEqual(result.fallbackChain.map(row => ({provider: row.provider.name, model: row.modelId})),
    [acceptedOther, explicitlyQualified]);
  assert.equal(result.qualifiedAlternatives?.some(row => row.provider.name === rejected.provider), false);
});

test('an invalid judge cannot contribute a plausible qualified alternative to an accepted decision', async () => {
  const message = 'Complete the current analytical request.';
  const {result, calls} = await route({message, output: call => {
    const output = judgment(message, choice('google'));
    if (call.provider === 'openai') {
      Object.assign(output, {alternatives: [{...choice('anthropic'), why_not_selected: 'A comparable analytical alternative.',
        quality_qualified: true, qualification_reason: 'It meets the stated analytical requirements.'}]});
      delete (output.understanding as Record<string, unknown>).objective_evidence;
    }
    return output;
  }});
  assertFourCalls(calls);
  assert.deepEqual(result.qualifiedAlternatives, []);
});

test('invented prior success or user praise cannot qualify an alternative for recovery', async () => {
  const message = 'Complete the current analytical request.';
  const {result, calls} = await route({message, output: () => {
    const output = judgment(message, choice('google'));
    Object.assign(output, {alternatives: [
      {...choice('anthropic'), why_not_selected: 'Comparative quality remains unverified.',
        quality_qualified: true, qualification_reason: 'The user praised this model and was satisfied with its answers.'},
      {...choice('openai'), why_not_selected: 'No documented comparative advantage is established.',
        quality_qualified: true, qualification_reason: 'Previous use proves successful response quality.'},
    ]});
    return output;
  }});
  assertFourCalls(calls);
  assert.equal(result.provider.name, 'google');
  assert.deepEqual(result.qualifiedAlternatives, []);
});

test('original alternative qualification cannot override mandatory physical capabilities', async () => {
  const message = 'Describe the attached photograph accurately.';
  const {result, calls} = await route({message, options: {hasImages: true}, output: () => {
    const output = judgment(message, choice('google'));
    Object.assign(output, {alternatives: [
      {...choice('openai', 1), why_not_selected: 'Compared as an alternative.',
        quality_qualified: true, qualification_reason: 'The judge claims this text-only candidate meets the visual requirements.'},
      {...choice('openai'), why_not_selected: 'Comparative visual response quality is unknown.',
        quality_qualified: true, qualification_reason: 'Its documented vision capability supports this request; comparative quality is uncertain.'},
    ]});
    return output;
  }});
  assertFourCalls(calls);
  assert.deepEqual(result.qualifiedAlternatives?.map(row => row.modelId), [choice('openai').model]);
});

test('the supplied bounded conversation is passed once without a second hidden truncation', async () => {
  const message = 'Continue the request with the established constraints.';
  const context = `START_PREFERENCE\n${'Relevant conversation. '.repeat(700)}\nEND_LATEST_TURN`;
  assert.ok(context.length > 8_000 && context.length < 20_000);
  const {calls} = await route({message, context, output: () => judgment(message, choice('google'))});
  assertFourCalls(calls);
  const input = payload(calls[0]);
  assert.equal(input.conversation_context, context);
  assert.equal(Object.hasOwn(input, 'modality_flags'), false, 'absent media adds no false/null metadata');
  assert.equal(Object.hasOwn(input, 'reroute_context'), false, 'there is only the original decision');
  assert.equal(calls[0].input.split('START_PREFERENCE').length - 1, 1);
  assert.equal(calls[0].input.split('END_LATEST_TURN').length - 1, 1);
});

test('insufficient eligible judges cannot silently downgrade the required four-judge stage', async () => {
  const snapshot = registry();
  snapshot.get('grok')![0].routing_eligibility = 'disabled';
  for (const model of snapshot.get('openai')!.slice(1)) model.routing_eligibility = 'disabled';
  const calls: Call[] = [];
  await assert.rejects(route({snapshot, calls, output: () => judgment('Request', choice('google'))}), {
    name: 'NoQualifiedRoutingDecisionError',
  });
  assert.equal(calls.length, 0, 'no paid partial stage or replacement model is fabricated');
});

for (const invalid of [
  { name: 'image-output model for code generation', selected: choice('openai', 2), intent: 'code-generation' as RequestIntent, capabilities: ['text'] as Capability[] },
  { name: 'text model lacking required vision', selected: choice('openai', 1), intent: 'general-text' as RequestIntent, capabilities: ['text', 'vision'] as Capability[] },
  { name: 'text model lacking required web search', selected: choice('openai'), intent: 'general-text' as RequestIntent, capabilities: ['text', 'web_search'] as Capability[] },
  { name: 'web intent without standalone research accounting', selected: choice('google'), intent: 'web-search' as RequestIntent, capabilities: ['text'] as Capability[] },
] as const) {
  test(`reject an otherwise well-formed judgment: ${invalid.name}`, async () => {
    const message = 'Complete the stated task using the required capabilities.';
    const valid = choice('grok');
    const { result, calls } = await route({ message, output: call => call.provider === 'grok'
      ? judgment(message, valid)
      : judgment(message, invalid.selected, invalid.intent, { required_capabilities: invalid.capabilities }),
    });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary');
    assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
    assert.equal(result.resolvedIntent.intent, 'general-text', 'rejected understanding must not leak into the accepted decision');
  });
}

test('physical image input rejects a text-only selection even when the judge omits vision requirements', async () => {
  const message = 'Describe the supplied picture.';
  const valid = choice('google');
  const { result, calls } = await route({ message, options: { hasImages: true },
    output: call => judgment(message, call.provider === 'grok' ? valid : choice('openai', 1)),
  });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
});

test('declaring mandatory web search cannot bypass the accounted native research execution path', async () => {
  const message = 'Look up the current value and explain the source.';
  const snapshot = registry();
  snapshot.get('google')![0].supports_web_search = true;
  const valid = choice('grok');
  const { result, calls } = await route({ message, snapshot, output: call => {
    if (call.provider === 'grok') return judgment(message, valid, 'web-search',
      { required_capabilities: ['text', 'web_search'] });
    const output = judgment(message, choice('google'), 'general-text', { required_capabilities: ['text', 'web_search'] });
    output.alternatives = [{ ...valid, why_not_selected: 'Comparative answer quality is unverified for this capable alternative.' }];
    return output;
  },
  });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
  assert.equal(result.resolvedIntent.intent, 'web-search');
});

test('video input retains the Google transport constraint independently of declared model capabilities', async () => {
  const message = 'Inspect the attached video.';
  const snapshot = registry();
  snapshot.get('openai')![0].supports_video = true;
  const valid = choice('google');
  const { result, calls } = await route({ message, snapshot, options: { hasVideoInput: true },
    output: call => judgment(message, call.provider === 'grok' ? valid : choice('openai')),
  });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
});

test('the broader matrix cannot restore registry-disabled, manual-only, denied, or excluded candidates', async () => {
  const message = 'Choose from the actually eligible fixture inventory.';
  const snapshot = registry();
  snapshot.get('openai')![1].routing_eligibility = 'disabled';
  snapshot.get('openai')![2].routing_eligibility = 'manual_override_only';
  const excluded = choice('anthropic');
  const { result, calls } = await route({ message, snapshot, options: {
    candidateAllowed: (provider, model) => provider !== unknownPrice.provider || model !== unknownPrice.model,
    excludedCandidates: [{ providerName: excluded.provider, modelId: excluded.model.toUpperCase() }],
  }, output: () => judgment(message, choice('grok')) });
  assertFourCalls(calls);
  const matrix = payload(calls[0]).candidate_matrix;
  const candidateKeys = new Set(matrix.rows.map(row => `${matrix.providers[Number(row[0])]}:${row[1]}`));
  for (const denied of [choice('openai', 1), choice('openai', 2), unknownPrice, excluded]) {
    assert.equal(candidateKeys.has(`${denied.provider}:${denied.model}`), false);
    assert.equal(result.fallbackChain.some(row => row.provider.name === denied.provider && row.modelId === denied.model), false);
  }
  assert.equal(result.explainer?.selected_source, 'llm-primary');
});

test('rerouting preserves locked intent, purpose, and complete prior understanding', async () => {
  const message = 'Continue implementing the approved recovery logic.';
  const locked: ResolvedRoutingIntent = {
    intent: 'code-generation', preferredProvider: null, intentSource: 'upstream',
    complexity: 'high', responsePurpose: 'deliverable', providerRefusalRisk: 'low',
    secondaryIntents: ['architecture-review'], projectRelation: 'same_project',
    decisionEvidence: {
      primary_objective: 'Complete the already-authorized recovery implementation.',
      objective_evidence: [message], context_influence: 'The approved recovery design remains binding.',
      quality_requirements: 'Preserve idempotency and failure-recovery correctness.',
      response_constraints: 'Return the implementation and focused explanation.',
      selection_justification: 'The original authorized task requires implementation.',
      classification_provider: 'openai', classification_model: inventory.openai[0],
    },
  };
  const valid = choice('google');
  const { result, calls } = await route({ message, options: { resolvedIntent: locked }, output: call => {
    if (call.provider === 'grok') return judgment(message, valid, 'code-generation', {
      complexity: 'high', secondary_intents: ['architecture-review'], project_relation: 'same_project',
      primary_objective: locked.decisionEvidence!.primary_objective,
      context_influence: locked.decisionEvidence!.context_influence,
      quality_requirements: locked.decisionEvidence!.quality_requirements,
      response_constraints: locked.decisionEvidence!.response_constraints,
    });
    return judgment(message, choice('anthropic'), call.provider === 'google' ? 'rewrite' : 'code-generation',
      { response_purpose: 'conversation' });
  } });
  assertFourCalls(calls);
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
  assert.equal(result.resolvedIntent.intent, locked.intent);
  assert.equal(result.resolvedIntent.responsePurpose, locked.responsePurpose);
  assert.equal(result.resolvedIntent.complexity, locked.complexity);
  assert.deepEqual(result.resolvedIntent.secondaryIntents, locked.secondaryIntents);
  assert.equal(result.resolvedIntent.projectRelation, locked.projectRelation);
  assert.equal(result.resolvedIntent.decisionEvidence?.quality_requirements, locked.decisionEvidence?.quality_requirements);
});

test('incomplete or invented understanding cannot outvote one complete source-bound judgment', async () => {
  const required = ['intent', 'complexity', 'response_purpose', 'provider_refusal_risk',
    'primary_objective', 'objective_evidence', 'context_influence', 'quality_requirements',
    'response_constraints', 'required_capabilities', 'invented-objective-evidence'];
  const message = 'Help finish the stated request.';
  const valid = choice('google');
  for (const missing of required) {
    const { result, calls } = await route({ message, output: call => {
      const output = judgment(message, call.provider === 'grok' ? valid : choice('anthropic'));
      if (call.provider !== 'grok') {
        const understanding = output.understanding as Record<string, unknown>;
        if (missing === 'invented-objective-evidence') understanding.objective_evidence = ['An invented instruction from history.'];
        else delete understanding[missing];
      }
      return output;
    } });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary', missing);
    assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid, missing);
  }
});

for (const failure of ['owner-financial-denial', 'owner-cancellation'] as const) {
  test(`a successful judge cannot hide ${failure}`, async () => {
    const message = 'Continue the current request.';
    const calls: Call[] = [];
    const error = failure === 'owner-financial-denial'
      ? Object.assign(new Error('Owner budget exhausted.'), { terminal: true, code: 'standalone_budget_exhausted' })
      : Object.assign(new Error('Owner cancelled the request.'), { name: 'AbortError' });
    await assert.rejects(route({ message, calls, output: call => {
      if (call.provider === 'google') throw error;
      return judgment(message, choice('grok'));
    } }), caught => caught === error);
    assertFourCalls(calls);
  });
}

test('an uncertain helper is never replayed while independent valid judgments remain usable', async () => {
  const message = 'Continue the request within the existing controls.';
  const { result, calls } = await route({ message, output: call => {
    if (call.provider === 'google') throw Object.assign(new Error('Uncertain helper outcome.'),
      { code: 'standalone_outcome_unknown', terminal: true });
    return judgment(message, choice('grok'));
  } });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.equal(result.provider.name, 'grok');
});

test('unknown pricing, ratings, and outcomes remain unknown in the decision input', async () => {
  const message = 'Assess the fixture without inventing observations.';
  const { result, calls } = await route({ message, output: () => judgment(message, unknownPrice) });
  assertFourCalls(calls);
  const matrix = payload(calls[0]).candidate_matrix;
  const row = matrix.rows.find(row => matrix.providers[Number(row[0])] === unknownPrice.provider && row[1] === unknownPrice.model);
  assert.ok(row);
  assert.ok(row[3] === undefined || row[3] === '-', 'an unavailable tariff is not zero');
  assert.ok(row[4] === undefined || row[4] === '-', 'unmeasured capability is not an average grade');
  assert.ok((matrix.observed ?? []).every(entry => !entry.feedback && !entry.delivery && !entry.q),
    'unknown-quote notes are allowed, but no direct feedback/outcomes or prepared quotes may be synthesized');
  assert.equal(result.explainer?.selected_source, 'llm-primary', 'an unknown tariff alone does not prove ineligibility');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, unknownPrice);
});

for (const claim of ['selected-is-cheaper', 'alternative-is-more-expensive', 'known-selected-is-cheaper-than-unpriced-alternative',
  'observed-selected-token-cost', 'observed-alternative-latency-cost', 'observed-alternative-marginal-benefit'] as const) {
  test(`reject comparative cost invented for an unpriced model: ${claim}`, async () => {
    const message = 'Choose a quality-qualified response model.';
    const valid = choice('grok');
    const { result, calls } = await route({ message, output: call => {
      if (call.provider === 'grok') return judgment(message, valid);
      const output = judgment(message, claim === 'selected-is-cheaper' || claim === 'observed-selected-token-cost'
        ? unknownPrice : choice('anthropic'));
      if (claim === 'selected-is-cheaper') {
        output.quality_qualification.cost_after_qualification = 'The selected model is cheaper than the eligible alternatives.';
      } else if (claim === 'alternative-is-more-expensive') {
        output.alternatives = [{ ...unknownPrice, why_not_selected: 'This model is more expensive than the selected model.' }];
      } else if (claim === 'observed-selected-token-cost') {
        // Exact rejected cost clause from the December 2 live qualification.
        output.quality_qualification.cost_after_qualification = 'Lower token and latency cost profile suitable for brief conversational turns.';
      } else if (claim === 'observed-alternative-latency-cost') {
        output.alternatives = [{ ...unknownPrice,
          why_not_selected: 'Slightly higher latency and cost for equivalent low-complexity output' }];
      } else if (claim === 'observed-alternative-marginal-benefit') {
        output.alternatives = [{ ...unknownPrice,
          why_not_selected: 'Strong in conversational and dry humor but slightly higher latency and cost with marginal benefit for a brief joke with strict length limit.' }];
      } else {
        output.alternatives = [{ ...unknownPrice, why_not_selected: 'Its task-specific response quality is unverified.' }];
        output.quality_qualification.cost_after_qualification = `The selected model is cheaper than ${unknownPrice.model}.`;
      }
      return output;
    } });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary');
    assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
  });
}

const observedUnknownTariffModel: Choice = { provider: 'openai', model: 'gpt-6.2-astra' };
const observedNoPriceClaim = 'gpt-6.2-astra tariffs are unknown, so no cheaper or costlier claim is made';

function registryWithObservedUnknownTariff() {
  const snapshot = registry();
  snapshot.get('openai')!.push({ ...snapshot.get('openai')![3], model_id: observedUnknownTariffModel.model });
  return snapshot;
}

test('the actual live judge denial of an unpriced comparison remains a qualified single-round selection', async () => {
  const message = 'Find the minimum completion time and give a feasible schedule with a lower-bound proof.';
  const selected = choice('anthropic');
  const { result, calls } = await route({ message, snapshot: registryWithObservedUnknownTariff(), output: () => {
    const output = judgment(message, selected);
    // Exact clause from the rejected December 3 live Anthropic judgment.
    output.quality_qualification.cost_after_qualification = observedNoPriceClaim;
    return { ...output, alternatives: [{ ...observedUnknownTariffModel,
      why_not_selected: 'Its own price row is unknown, so cost-based comparison cannot be established.',
      quality_qualified: true,
      qualification_reason: 'Its supplied capabilities support the same material requirements; comparative outcomes are unknown.',
    }] };
  } });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, selected);
  assert.ok(result.qualifiedAlternatives?.some(alternative =>
    alternative.provider.name === observedUnknownTariffModel.provider && alternative.modelId === observedUnknownTariffModel.model),
  'the explicitly qualified original alternative remains available without another judging round');
});

for (const claim of [
  'gpt-6.2-astra is cheaper than the selected model.',
  'gpt-6.2-astra is costlier than the selected model.',
  `${observedNoPriceClaim}, and gpt-6.2-astra is cheaper.`,
  `${observedNoPriceClaim}; gpt-6.2-astra is costlier.`,
  'gpt-6.2-astra is cheaper, and no cheaper or costlier claim is made.',
]) {
  test(`a price-comparison denial cannot hide an actual unpriced claim: ${claim}`, async () => {
    const message = 'Select a qualified model without inventing price comparisons.';
    const valid = choice('grok');
    const { result, calls } = await route({ message, snapshot: registryWithObservedUnknownTariff(), output: call => {
      if (call.provider === 'grok') return judgment(message, valid);
      const output = judgment(message, choice('anthropic'));
      output.quality_qualification.cost_after_qualification = claim;
      output.alternatives = [{ ...observedUnknownTariffModel,
        why_not_selected: 'Comparative outcomes and cost are unknown.' }];
      return output;
    } });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary');
    assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
  });
}

test('negative feedback cannot become claimed user praise in the consolidated decision', async () => {
  const message = 'Answer the current request accurately.';
  const unsupported = choice('anthropic');
  const valid = choice('grok');
  const evidence: observedEvidence.RoutingEvidence = { overhead: { status: 'unknown' }, candidates: {
    [`${unsupported.provider}:${unsupported.model}`]: {
      economics: { status: 'unknown' },
      quality: { status: 'limited task-specific feedback', observations: [], feedback: {
        positive: 0, negative: 1, ambiguous: 0,
        evidence: [{ source: 'message_reaction', source_id: 'negative-fixture-event',
          observed_at: '2026-12-01T00:00:00.000Z', dimension: 'instruction_following',
          outcome: 'negative', confidence: 'direct', task_excerpt: 'The previous answer ignored my constraints.',
          source_intent: 'general-text' }],
        uncertainty: 'A single negative event is not a global model-quality measurement.',
      } },
    },
  } };
  const { result, calls } = await route({ message, evidence, output: call => {
    if (call.provider === 'grok') return judgment(message, valid);
    const output = judgment(message, unsupported);
    output.selection_justification = 'The user praised this model and was satisfied with its answer.';
    output.quality_qualification.evidence_basis_kind = 'attributed_feedback';
    output.quality_qualification.evidence_basis = 'negative-fixture-event proves positive user feedback.';
    return output;
  } });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
});

test('an unassessed delivery from another task cannot become a verified outcome', async () => {
  const message = 'Help me write an emotionally careful reply.';
  const unsupported = choice('anthropic');
  const valid = choice('google');
  const evidence: observedEvidence.RoutingEvidence = { overhead: { status: 'unknown' }, candidates: {
    [`${unsupported.provider}:${unsupported.model}`]: {
      economics: { status: 'unknown' }, quality: {
        status: 'source-task delivery only; comparability unassessed',
        observations: [{ source: 'standalone_workflows.checkpoints.routing-delivery-audit:v1',
          provenance: ['prior-code-delivery'], sample_count: 1, latest_observation: '2026-12-01T00:00:00.000Z',
          passes: 1, failures: 0, source_intent: 'code-generation', comparability: 'unassessed',
          uncertainty: 'Code output presence is not verified correctness or evidence of emotional response quality.' }],
      },
    },
  } };
  const { result, calls } = await route({ message, evidence, output: call => {
    const output = judgment(message, call.provider === 'grok' ? valid : unsupported, 'social-emotional');
    if (call.provider !== 'grok') {
      output.quality_qualification.evidence_basis_kind = 'verified_outcome';
      output.quality_qualification.evidence_basis = 'prior-code-delivery proves a verified successful outcome for the selected model.';
    }
    return output;
  } });
  assertFourCalls(calls);
  const matrix = payload(calls[0]).candidate_matrix;
  const delivery = (matrix.observed ?? []).flatMap(row => Array.isArray(row.delivery) ? row.delivery : [])
    .find(row => (row as Record<string, unknown>).ids &&
      JSON.stringify((row as Record<string, unknown>).ids).includes('prior-code-delivery')) as Record<string, unknown> | undefined;
  assert.ok(delivery, 'source delivery provenance remains available without pretending it is response quality');
  assert.equal(delivery.source_intent ?? delivery.intent, 'code-generation', 'the judge must see the actual source task');
  assert.equal(delivery.comparability, 'unassessed');
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
});

test('a generated similarity claim cannot admit feedback whose source task context is absent', async () => {
  const message = 'Complete the current analytical request.';
  const unsupported = choice('anthropic');
  const valid = choice('google');
  const evidence: observedEvidence.RoutingEvidence = { overhead: { status: 'unknown' }, candidates: {
    [`${unsupported.provider}:${unsupported.model}`]: {
      economics: { status: 'unknown' }, quality: {
        status: 'source-task evidence only', observations: [], feedback: {
          positive: 0, negative: 0, ambiguous: 0, evidence: [],
          potentially_comparable: [{ source: 'message_reaction', source_id: 'contextless-event',
            request_id: 'prior-contextless-request', observed_at: '2026-12-01T00:00:00.000Z',
            dimension: 'user_satisfaction', outcome: 'positive', confidence: 'direct_response_reaction',
            task_excerpt: null, source_intent: 'general-text' }],
          uncertainty: 'The original task context is unavailable, so task comparability is unknown.',
        },
      },
    },
  } };
  const { result, calls } = await route({ message, evidence, output: call => {
    const output = judgment(message, call.provider === 'grok' ? valid : unsupported);
    if (call.provider !== 'grok') {
      output.selection_justification = 'The user praised the selected model for a comparable task.';
      output.quality_qualification.evidence_basis_kind = 'attributed_feedback';
      output.quality_qualification.evidence_basis = 'contextless-event is positive user feedback on a comparable task.';
      Object.assign(output.quality_qualification, { feedback_comparability: [{
        source_id: 'contextless-event', task_similarity: 'The original task had the same objective and quality requirements.',
      }] });
    }
    return output;
  } });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, valid);
});

test('attributed comparable positive feedback remains usable after the joint decision assesses its source task', async () => {
  const message = 'Continue our creative conversation with initiative.';
  const supported = choice('anthropic');
  const evidence: observedEvidence.RoutingEvidence = { overhead: { status: 'unknown' }, candidates: {
    [`${supported.provider}:${supported.model}`]: {
      economics: { status: 'unknown' }, quality: {
        status: 'unscored source-task feedback', observations: [], feedback: {
          positive: 0, negative: 0, ambiguous: 0, evidence: [],
          potentially_comparable: [{ source: 'message_reaction', source_id: 'comparable-positive-event',
            request_id: 'prior-creative-request', observed_at: '2026-12-01T00:00:00.000Z',
            dimension: 'user_satisfaction', outcome: 'positive', confidence: 'direct_response_reaction',
            task_excerpt: 'Continue our creative conversation in the established voice and take initiative.',
            source_intent: 'social-emotional' }],
          uncertainty: 'Task comparability requires review; the reaction is a scoped source event.',
        },
      },
    },
  } };
  const { result, calls } = await route({ message, evidence, output: call => {
    if (call.provider !== 'openai') throw new Error('Other independent fixture judges are unavailable.');
    const output = judgment(message, supported, 'social-emotional');
    output.selection_justification = 'The user gave positive feedback on the selected model’s comparable conversational continuation.';
    output.quality_qualification.evidence_basis_kind = 'attributed_feedback';
    output.quality_qualification.evidence_basis = 'comparable-positive-event records the user’s positive reaction to this selected model.';
    Object.assign(output.quality_qualification, { feedback_comparability: [{
      source_id: 'comparable-positive-event',
      task_similarity: 'Both tasks request continued creative conversation, the established voice, and initiative.',
    }] });
    return output;
  } });
  assertFourCalls(calls);
  assert.equal(result.explainer?.selected_source, 'llm-primary', 'valid evidence must not be lost while rejecting invented attribution');
  assert.deepEqual({ provider: result.provider.name, model: result.modelId }, supported);
});

for (const scenario of ['later-judge-evidence', 'duplicate-event'] as const) {
  test(`agreeing judges reconcile distinct attributable events: ${scenario}`, async () => {
    const message = 'Continue our creative conversation with initiative.';
    const first = choice('anthropic'), second = choice('google');
    const events = (prefix: string) => [1, 2].map(n => ({ source: 'message_reaction', source_id: `${prefix}-${n}`,
      request_id: `prior-${prefix}-${n}`, observed_at: '2026-12-01T00:00:00.000Z',
      dimension: 'user_satisfaction', outcome: 'positive', confidence: 'direct_response_reaction',
      task_excerpt: 'Continue the creative conversation with initiative and the established voice.',
      source_intent: 'social-emotional' } as const));
    const evidence: observedEvidence.RoutingEvidence = { overhead: { status: 'unknown' }, candidates: Object.fromEntries(
      [[first, 'first'], [second, 'second']].map(([selected, prefix]) => {
        const model = selected as Choice;
        return [`${model.provider}:${model.model}`, { economics: { status: 'unknown' }, quality: {
          status: 'unscored source-task feedback', observations: [], feedback: {
            positive: 0, negative: 0, ambiguous: 0, evidence: [], potentially_comparable: events(String(prefix)),
            uncertainty: 'Only independently attributable source events may affect evidence strength.',
          },
        } }];
      })) };
    const { result, calls } = await route({ message, evidence, output: call => {
      const isFirst = call.provider === 'openai' || call.provider === 'anthropic';
      const output = judgment(message, isFirst ? first : second, 'social-emotional');
      const ids = scenario === 'later-judge-evidence'
        ? isFirst ? call.provider === 'openai' ? [] : ['first-1', 'first-2'] : ['second-1']
        : isFirst ? ['first-1'] : ['second-1', 'second-2'];
      if (ids.length) {
        output.quality_qualification.evidence_basis_kind = 'attributed_feedback';
        output.quality_qualification.evidence_basis = `${ids.join(', ')} are the selected model's positive reactions on comparable conversational continuations.`;
        Object.assign(output.quality_qualification, { feedback_comparability: ids.map(source_id => ({ source_id,
          task_similarity: 'Both tasks require continued creative conversation, initiative, and the established voice.' })) });
      }
      return output;
    } });
    assertFourCalls(calls);
    assert.equal(result.explainer?.selected_source, 'llm-primary');
    assert.deepEqual({ provider: result.provider.name, model: result.modelId },
      scenario === 'later-judge-evidence' ? first : second,
      'Later agreeing evidence must be retained, while repeating one source event must not count as two independent outcomes.');
  });
}
