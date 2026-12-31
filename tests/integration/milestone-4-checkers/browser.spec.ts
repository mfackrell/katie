import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmProvider, ProviderResponse } from '../../../lib/providers/types';

const mocked = vi.hoisted(() => {
  class MockStandaloneAuthorizationError extends Error {
    readonly code = 'standalone_authorization_denied';
    readonly status = 403;
  }

  class MockSessionVerificationUnavailable extends MockStandaloneAuthorizationError {}

  class MockProviderResponseError extends Error {
    readonly retryable: boolean;
    readonly code: string;

    constructor(message: string, retryable: boolean, code: string) {
      super(message);
      this.retryable = retryable;
      this.code = code;
    }
  }

  return {
    authenticateStandalonePrincipal: vi.fn(),
    getAvailableProviders: vi.fn(),
    chooseProvider: vi.fn(),
    runWithOrchestratorAccounting: vi.fn(<T>(operation: () => T) => operation()),
    assertProviderOutput: vi.fn(),
    MockStandaloneAuthorizationError,
    MockSessionVerificationUnavailable,
    MockProviderResponseError,
  };
});

vi.mock('../../../lib/standalone-accounting/auth', () => ({
  StandaloneAuthorizationError: mocked.MockStandaloneAuthorizationError,
  SessionVerificationUnavailable: mocked.MockSessionVerificationUnavailable,
  authenticateStandalonePrincipal: mocked.authenticateStandalonePrincipal,
}));

vi.mock('../../../lib/providers', () => ({
  getAvailableProviders: mocked.getAvailableProviders,
}));

vi.mock('../../../lib/router/master-router', () => ({
  chooseProvider: mocked.chooseProvider,
}));

vi.mock('../../../lib/providers/response-errors', () => ({
  ProviderResponseError: mocked.MockProviderResponseError,
  assertProviderOutput: mocked.assertProviderOutput,
}));

vi.mock('../../../lib/standalone-accounting/context', () => ({
  runWithOrchestratorAccounting: mocked.runWithOrchestratorAccounting,
}));

import { POST } from '../../../app/api/milestone-4-checkers/route';

function createRequest(payload: unknown): Request {
  return new Request('http://localhost/api/milestone-4-checkers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function providerResponse(
  provider: ProviderResponse['provider'],
  model: string,
  text: string,
): ProviderResponse {
  return {
    text,
    provider,
    model,
    providerResponseId: `resp-${crypto.randomUUID()}`,
  };
}

function fixtureState() {
  return {
    draw: { rep: 1, idle: 0 },
    rows: ['........', '........', '........', '........', '........', '..b.....', '.r......', '........'],
    turn: 'b' as const,
    forced: null,
    result: 'in_progress' as const,
    status: 'Black to move',
    winner: '' as const,
  };
}

function fixtureLegalMoves() {
  return [{ from: [5, 2] as [number, number], to: [7, 0] as [number, number] }];
}

function fixturePayload() {
  return {
    state: fixtureState(),
    legalMoves: fixtureLegalMoves(),
  };
}

function providerWithGenerate(
  name: LlmProvider['name'],
  models: string[],
  generate: LlmProvider['generate'],
): LlmProvider {
  return {
    name,
    listModels: vi.fn(async () => models),
    generate,
  };
}

describe('checkers routed AI API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.KATIE_OWNER_AUTH_USER_ID = 'owner-1';
    mocked.authenticateStandalonePrincipal.mockResolvedValue({ id: 'owner-1', isAnonymous: false });
    mocked.assertProviderOutput.mockImplementation(() => undefined);
  });

  it('blocks unauthenticated calls before any paid inference attempt', async () => {
    mocked.authenticateStandalonePrincipal.mockRejectedValue(
      new mocked.MockStandaloneAuthorizationError('denied'),
    );

    const provider = providerWithGenerate(
      'anthropic',
      ['claude-sonnet-5-5-20260101'],
      vi.fn(async () =>
        providerResponse('anthropic', 'claude-sonnet-5-5-20260101', '{"from":[5,2],"to":[7,0]}'),
      ),
    );
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'claude-sonnet-5-5-20260101' });

    const response = await POST(createRequest(fixturePayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.outcome).toBe('auth_required');
    expect(mocked.getAvailableProviders).not.toHaveBeenCalled();
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('routes default turns to anthropic sonnet and returns top-level provider/model', async () => {
    const anthropicModel = 'claude-sonnet-5-5-20260101';
    const generate = vi.fn<LlmProvider['generate']>(async () =>
      providerResponse('anthropic', anthropicModel, '{"from":[5,2],"to":[7,0]}'),
    );

    const anthropicProvider = providerWithGenerate('anthropic', [anthropicModel], generate);
    const openaiProvider = providerWithGenerate(
      'openai',
      ['gpt-6.2-sol-20260101'],
      vi.fn(async () => providerResponse('openai', 'gpt-6.2-sol-20260101', '{"from":[5,2],"to":[7,0]}')),
    );

    mocked.getAvailableProviders.mockReturnValue([openaiProvider, anthropicProvider]);
    mocked.chooseProvider.mockResolvedValue({
      provider: anthropicProvider,
      modelId: anthropicModel,
    });

    const response = await POST(createRequest(fixturePayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('success');
    expect(body.move).toEqual({ from: [5, 2], to: [7, 0] });
    expect(body.provider).toBe('anthropic');
    expect(body.model).toBe(anthropicModel);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(mocked.chooseProvider).toHaveBeenCalledTimes(1);

    const chooseProviderCall = mocked.chooseProvider.mock.calls[0];
    expect((chooseProviderCall[2] as Array<LlmProvider>).map((candidate) => candidate.name)).toEqual([
      'anthropic',
    ]);
    expect(chooseProviderCall[3]).toMatchObject({ requiredProvider: 'anthropic' });
  });

  it('uses the selected dropdown model when it is offered', async () => {
    const openaiModel = 'gpt-6.2-sol-20260101';
    const openaiGenerate = vi.fn(async () =>
      providerResponse('openai', openaiModel, '{"from":[5,2],"to":[7,0]}'),
    );
    const openaiProvider = providerWithGenerate('openai', [openaiModel], openaiGenerate);
    const anthropicProvider = providerWithGenerate(
      'anthropic',
      ['claude-sonnet-5-5-20260101'],
      vi.fn(async () =>
        providerResponse('anthropic', 'claude-sonnet-5-5-20260101', '{"from":[5,2],"to":[7,0]}'),
      ),
    );

    mocked.getAvailableProviders.mockReturnValue([anthropicProvider, openaiProvider]);
    mocked.chooseProvider.mockResolvedValue({ provider: openaiProvider, modelId: openaiModel });

    const response = await POST(
      createRequest({
        ...fixturePayload(),
        model: 'openai/gpt-6.2-sol',
      }) as never,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('success');
    expect(body.provider).toBe('openai');
    expect(body.model).toBe(openaiModel);
    expect(openaiGenerate).toHaveBeenCalledTimes(1);
    expect(mocked.chooseProvider).toHaveBeenCalledTimes(1);

    const chooseProviderCall = mocked.chooseProvider.mock.calls[0];
    expect((chooseProviderCall[2] as Array<LlmProvider>).map((candidate) => candidate.name)).toEqual([
      'openai',
    ]);
    expect(chooseProviderCall[3]).toMatchObject({ requiredProvider: 'openai' });
  });

  it('rejects models that are not in the offered dropdown list', async () => {
    const anthropicProvider = providerWithGenerate(
      'anthropic',
      ['claude-sonnet-5-5-20260101'],
      vi.fn(async () =>
        providerResponse('anthropic', 'claude-sonnet-5-5-20260101', '{"from":[5,2],"to":[7,0]}'),
      ),
    );
    mocked.getAvailableProviders.mockReturnValue([anthropicProvider]);

    const response = await POST(
      createRequest({
        ...fixturePayload(),
        model: 'anthropic/not-offered',
      }) as never,
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.outcome).toBe('failure');
    expect(body.reason).toBe('model_not_offered');
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
    expect(anthropicProvider.generate).not.toHaveBeenCalled();
  });

  it('retries malformed structured output and succeeds with a legal move', async () => {
    const anthropicModel = 'claude-sonnet-5-5-20260101';
    const generate = vi
      .fn()
      .mockResolvedValueOnce(providerResponse('anthropic', anthropicModel, 'not-json'))
      .mockResolvedValueOnce(providerResponse('anthropic', anthropicModel, '{"from":[5,2]}'))
      .mockResolvedValueOnce(providerResponse('anthropic', anthropicModel, '{"from":[5,2],"to":[7,0]}'));

    const provider = providerWithGenerate('anthropic', [anthropicModel], generate);
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: anthropicModel });

    const response = await POST(createRequest(fixturePayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('success');
    expect(body.move).toEqual({ from: [5, 2], to: [7, 0] });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(body.attempts).toHaveLength(3);
    expect(body.attempts[0].legality).toBe('malformed');
    expect(body.attempts[1].legality).toBe('malformed');
    expect(body.attempts[2].legality).toBe('valid');
  });

  it('retries illegal moves with bounded attempts and then fails explicitly', async () => {
    const anthropicModel = 'claude-sonnet-5-5-20260101';
    const generate = vi.fn(async () =>
      providerResponse('anthropic', anthropicModel, '{"from":[5,2],"to":[6,3]}'),
    );

    const provider = providerWithGenerate('anthropic', [anthropicModel], generate);
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: anthropicModel });

    const response = await POST(createRequest(fixturePayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('failure');
    expect(body.reason).toBe('retry_exhausted');
    expect(generate).toHaveBeenCalledTimes(3);
    expect(body.attempts).toHaveLength(3);
    expect(body.attempts.every((attempt: { legality: string }) => attempt.legality === 'illegal')).toBe(true);
  });

  it('rejects mismatched legal-move payloads without calling routing', async () => {
    const provider = providerWithGenerate(
      'anthropic',
      ['claude-sonnet-5-5-20260101'],
      vi.fn(async () =>
        providerResponse('anthropic', 'claude-sonnet-5-5-20260101', '{"from":[5,2],"to":[7,0]}'),
      ),
    );
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'claude-sonnet-5-5-20260101' });

    const response = await POST(
      createRequest({
        state: fixtureState(),
        legalMoves: [{ from: [5, 2], to: [6, 3] }],
      }) as never,
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.outcome).toBe('failure');
    expect(body.reason).toBe('legal_moves_mismatch');
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });
});
