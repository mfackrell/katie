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

import { POST } from '../../../app/api/milestone-3-tic-tac-toe/route';

function createRequest(payload: unknown): Request {
  return new Request('http://localhost/api/milestone-3-tic-tac-toe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function providerResponse(text: string): ProviderResponse {
  return {
    text,
    provider: 'openai',
    model: 'test-model',
    providerResponseId: `resp-${crypto.randomUUID()}`,
  };
}

function fixtureBoardPayload() {
  return {
    board: ['X', '', '', '', '', '', '', '', ''],
    legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
  };
}

function providerWithGenerate(generate: LlmProvider['generate']): LlmProvider {
  return {
    name: 'openai',
    listModels: vi.fn(async () => ['test-model']),
    generate,
  };
}

describe('tic-tac-toe routed AI API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.KATIE_OWNER_AUTH_USER_ID = 'owner-1';
    mocked.authenticateStandalonePrincipal.mockResolvedValue({ id: 'owner-1', isAnonymous: false });
  });

  it('blocks unauthenticated calls before any paid inference attempt', async () => {
    mocked.authenticateStandalonePrincipal.mockRejectedValue(
      new mocked.MockStandaloneAuthorizationError('denied'),
    );

    const provider = providerWithGenerate(vi.fn(async () => providerResponse('{"move":1}')));
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'test-model' });

    const response = await POST(createRequest(fixtureBoardPayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.outcome).toBe('auth_required');
    expect(mocked.getAvailableProviders).not.toHaveBeenCalled();
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('retries malformed structured output and succeeds with a legal move', async () => {
    const generate = vi
      .fn()
       .mockResolvedValueOnce(providerResponse('not-json'))
       .mockResolvedValueOnce(providerResponse('{"move":"2"}'))
       .mockResolvedValueOnce(providerResponse('{"move":4}'));

    const provider = providerWithGenerate(generate);
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'test-model' });

    const response = await POST(createRequest(fixtureBoardPayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('success');
    expect(body.move).toBe(4);
    expect(generate).toHaveBeenCalledTimes(3);
    expect(body.attempts).toHaveLength(3);
    expect(body.attempts[0].legality).toBe('malformed');
    expect(body.attempts[1].legality).toBe('malformed');
    expect(body.attempts[2].legality).toBe('valid');
  });

  it('retries illegal moves with bounded attempts and then fails explicitly', async () => {
    const generate = vi.fn(async () => providerResponse('{"move":0}'));
    const provider = providerWithGenerate(generate);
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'test-model' });

    const response = await POST(createRequest(fixtureBoardPayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('failure');
    expect(body.reason).toBe('retry_exhausted');
    expect(generate).toHaveBeenCalledTimes(3);
    expect(body.attempts).toHaveLength(3);
    expect(body.attempts.every((attempt: { legality: string }) => attempt.legality === 'illegal')).toBe(true);
  });

  it('retries retryable provider errors and then succeeds', async () => {
    const generate = vi
      .fn()
       .mockRejectedValueOnce(new mocked.MockProviderResponseError('temporary', true, 'EMPTY_RESPONSE'))
       .mockResolvedValueOnce(providerResponse('{"move":2}'));

    const provider = providerWithGenerate(generate);
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'test-model' });

    const response = await POST(createRequest(fixtureBoardPayload()) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe('success');
    expect(body.move).toBe(2);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(body.attempts[0].retryable).toBe(true);
    expect(body.attempts[0].legality).toBe('provider_failure');
  });

  it('rejects mismatched legal-move payloads without calling routing', async () => {
    const provider = providerWithGenerate(vi.fn(async () => providerResponse('{"move":1}')));
    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({ provider, modelId: 'test-model' });

    const response = await POST(
      createRequest({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [0, 1, 2, 3, 4, 5, 6, 7, 8],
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
