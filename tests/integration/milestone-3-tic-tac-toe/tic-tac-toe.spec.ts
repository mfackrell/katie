import { describe, expect, it, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocked = vi.hoisted(() => ({
  authenticateStandalonePrincipal: vi.fn(),
  getAvailableProviders: vi.fn(),
  chooseProvider: vi.fn(),
  runWithOrchestratorAccounting: vi.fn(async <T>(task: () => Promise<T>) => task()),
  assertProviderOutput: vi.fn(),
}));

vi.mock('@/lib/standalone-accounting/auth', () => ({
  authenticateStandalonePrincipal: mocked.authenticateStandalonePrincipal,
  StandaloneAuthorizationError: class extends Error {
    status = 403;
  },
}));

vi.mock('@/lib/providers', () => ({
  getAvailableProviders: mocked.getAvailableProviders,
}));

vi.mock('@/lib/router/master-router', () => ({
  chooseProvider: mocked.chooseProvider,
}));

vi.mock('@/lib/standalone-accounting/context', () => ({
  runWithOrchestratorAccounting: mocked.runWithOrchestratorAccounting,
}));

vi.mock('@/lib/providers/response-errors', () => ({
  assertProviderOutput: mocked.assertProviderOutput,
  ProviderResponseError: class extends Error {
    retryable: boolean;

    constructor(message: string, retryable = false) {
      super(message);
      this.name = 'ProviderResponseError';
      this.retryable = retryable;
    }
  },
}));

vi.mock('@/lib/milestone-3-tic-tac-toe/ai', () => ({
  createAiTurnId: () => 'turn-generated',
  listLegalMoves: (board: string[]) => board
    .map((cell, index) => (cell === '' ? index : -1))
    .filter((index) => index >= 0),
}));

import { POST } from '../../../app/api/milestone-3-tic-tac-toe/route';

function createRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/milestone-3-tic-tac-toe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner-token',
    },
    body: JSON.stringify(body),
  });
}

describe('milestone 3 tic-tac-toe routed API route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.runWithOrchestratorAccounting.mockImplementation(async <T>(task: () => Promise<T>) => task());
    mocked.assertProviderOutput.mockImplementation(() => undefined);
    process.env.KATIE_OWNER_AUTH_USER_ID = '11111111-1111-4111-8111-111111111111';
  });

  it('returns auth_required for unauthenticated calls and avoids inference', async () => {
    mocked.authenticateStandalonePrincipal.mockRejectedValueOnce(new Error('missing session'));

    const response = await POST(createRequest({
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      turnId: 'turn-auth',
    }));

    expect(response.status).toBe(401);
    const payload = await response.json();
    expect(payload.outcome).toBe('auth_required');
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
  });

  it('rejects anonymous sessions before paid inference is attempted', async () => {
    mocked.authenticateStandalonePrincipal.mockResolvedValueOnce({
      id: '22222222-2222-4222-8222-222222222222',
      isAnonymous: true,
    });

    const response = await POST(createRequest({
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      turnId: 'turn-guest',
    }));

    expect(response.status).toBe(403);
    const payload = await response.json();
    expect(payload.outcome).toBe('auth_required');
    expect(mocked.getAvailableProviders).not.toHaveBeenCalled();
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
  });

  it('retries malformed and illegal model output, then applies the first legal move', async () => {
    mocked.authenticateStandalonePrincipal.mockResolvedValue({
      id: process.env.KATIE_OWNER_AUTH_USER_ID,
      isAnonymous: false,
    });

    const provider = {
      name: 'openai',
      listModels: vi.fn(async () => ['gpt-test']),
      generate: vi
        .fn()
        .mockResolvedValueOnce({ provider: 'openai', model: 'gpt-test', text: 'not-json', providerResponseId: 'r1' })
        .mockResolvedValueOnce({ provider: 'openai', model: 'gpt-test', text: '{"move":0}', providerResponseId: 'r2' })
        .mockResolvedValueOnce({ provider: 'openai', model: 'gpt-test', text: '{"move":4}', providerResponseId: 'r3' }),
    };

    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({
      provider,
      modelId: 'gpt-test',
      fallbackChain: [],
      reasoning: 'test',
      routerModel: 'router-test',
      resolvedIntent: {
        intent: 'general-chat',
        preferredProvider: null,
        intentSource: 'fallback',
      },
      authority: 'llm',
    });

    const response = await POST(createRequest({
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      turnId: 'turn-retry',
    }));

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.outcome).toBe('success');
    expect(payload.move).toBe(4);
    expect(payload.attempts).toHaveLength(3);
    expect(payload.attempts[0].legality).toBe('malformed');
    expect(payload.attempts[1].legality).toBe('illegal');
    expect(payload.attempts[2].legality).toBe('valid');
    expect(provider.generate).toHaveBeenCalledTimes(3);
  });

  it('retries a strategically unsafe legal move that allows an immediate X win', async () => {
    mocked.authenticateStandalonePrincipal.mockResolvedValue({
      id: process.env.KATIE_OWNER_AUTH_USER_ID,
      isAnonymous: false,
    });

    const provider = {
      name: 'openai',
      listModels: vi.fn(async () => ['gpt-test']),
      generate: vi
        .fn()
        .mockResolvedValueOnce({ provider: 'openai', model: 'gpt-test', text: '{"move":8}', providerResponseId: 'unsafe-1' })
        .mockResolvedValueOnce({ provider: 'openai', model: 'gpt-test', text: '{"move":2}', providerResponseId: 'safe-2' }),
    };

    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({
      provider,
      modelId: 'gpt-test',
      fallbackChain: [],
      reasoning: 'test',
      routerModel: 'router-test',
      resolvedIntent: {
        intent: 'general-chat',
        preferredProvider: null,
        intentSource: 'fallback',
      },
      authority: 'llm',
    });

    const response = await POST(createRequest({
      board: ['X', 'X', '', '', 'O', '', '', '', ''],
      legalMoves: [2, 3, 5, 6, 7, 8],
      turnId: 'turn-unsafe',
    }));

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.outcome).toBe('success');
    expect(payload.move).toBe(2);
    expect(payload.attempts).toHaveLength(2);
    expect(payload.attempts[0].legality).toBe('illegal');
    expect(payload.attempts[0].failureReason).toContain('immediate X win');
    expect(payload.attempts[1].legality).toBe('valid');
    expect(provider.generate).toHaveBeenCalledTimes(2);
  });

  it('fails after bounded retries with no fabricated move', async () => {
    mocked.authenticateStandalonePrincipal.mockResolvedValue({
      id: process.env.KATIE_OWNER_AUTH_USER_ID,
      isAnonymous: false,
    });

    const provider = {
      name: 'openai',
      listModels: vi.fn(async () => ['gpt-test']),
      generate: vi
        .fn()
        .mockResolvedValue({ provider: 'openai', model: 'gpt-test', text: '{"move":0}', providerResponseId: 'retry' }),
    };

    mocked.getAvailableProviders.mockReturnValue([provider]);
    mocked.chooseProvider.mockResolvedValue({
      provider,
      modelId: 'gpt-test',
      fallbackChain: [],
      reasoning: 'test',
      routerModel: 'router-test',
      resolvedIntent: {
        intent: 'general-chat',
        preferredProvider: null,
        intentSource: 'fallback',
      },
      authority: 'llm',
    });

    const response = await POST(createRequest({
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      turnId: 'turn-failure',
    }));

    expect(response.status).toBe(502);
    const payload = await response.json();
    expect(payload.outcome).toBe('failure');
    expect(payload.move).toBeUndefined();
    expect(payload.attempts).toHaveLength(3);
    expect(payload.attempts[2].outcome).toBe('failed');
  });

  it('rejects illegal request payloads before routing', async () => {
    mocked.authenticateStandalonePrincipal.mockResolvedValue({
      id: process.env.KATIE_OWNER_AUTH_USER_ID,
      isAnonymous: false,
    });

    const response = await POST(createRequest({
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [0, 1, 2],
      turnId: 'turn-invalid',
    }));

    expect(response.status).toBe(400);
    const payload = await response.json();
    expect(payload.outcome).toBe('failure');
    expect(mocked.getAvailableProviders).not.toHaveBeenCalled();
    expect(mocked.chooseProvider).not.toHaveBeenCalled();
  });
});
