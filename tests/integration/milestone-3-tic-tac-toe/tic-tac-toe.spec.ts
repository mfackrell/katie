import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/milestone-3-tic-tac-toe/ai', () => ({
  playRoutedAiTurn: vi.fn(),
}));

vi.mock('@/lib/standalone-accounting/context', async () => {
  const actual = await vi.importActual<typeof import('@/lib/standalone-accounting/context')>(
    '@/lib/standalone-accounting/context',
  );
  return {
    ...actual,
    runWithOrchestratorAccounting: vi.fn((operation: () => unknown) => operation()),
  };
});

vi.mock('@/lib/standalone-accounting/auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/standalone-accounting/auth')>(
    '@/lib/standalone-accounting/auth',
  );
  return {
    ...actual,
    authenticateStandalonePrincipal: vi.fn(),
  };
});

import { POST } from '@/app/api/milestone-3-tic-tac-toe/route';
import { playRoutedAiTurn } from '@/lib/milestone-3-tic-tac-toe/ai';
import {
  authenticateStandalonePrincipal,
  StandaloneAuthorizationError,
  SessionVerificationUnavailable,
} from '@/lib/standalone-accounting/auth';
import { runWithOrchestratorAccounting } from '@/lib/standalone-accounting/context';

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/milestone-3-tic-tac-toe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('milestone 3 tic-tac-toe AI route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects mismatched legal moves before auth and inference', async () => {
    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3],
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ outcome: 'failure', reason: 'invalid_request' });
    expect(vi.mocked(authenticateStandalonePrincipal)).not.toHaveBeenCalled();
    expect(vi.mocked(playRoutedAiTurn)).not.toHaveBeenCalled();
  });

  it('blocks anonymous sessions before paid inference', async () => {
    vi.mocked(authenticateStandalonePrincipal).mockResolvedValue({
      id: 'owner-id',
      isAnonymous: true,
    });

    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ outcome: 'auth_required' });
    expect(vi.mocked(playRoutedAiTurn)).not.toHaveBeenCalled();
    expect(vi.mocked(runWithOrchestratorAccounting)).not.toHaveBeenCalled();
  });

  it('returns explicit auth-required when authorization fails', async () => {
    vi.mocked(authenticateStandalonePrincipal).mockRejectedValue(
      new StandaloneAuthorizationError('denied'),
    );

    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ outcome: 'auth_required' });
    expect(vi.mocked(playRoutedAiTurn)).not.toHaveBeenCalled();
  });

  it('returns session-unavailable failure when auth verification is unavailable', async () => {
    vi.mocked(authenticateStandalonePrincipal).mockRejectedValue(
      new SessionVerificationUnavailable('transient outage'),
    );

    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      outcome: 'failure',
      reason: 'session_unavailable',
    });
    expect(vi.mocked(playRoutedAiTurn)).not.toHaveBeenCalled();
  });

  it('returns successful legal moves from routed inference', async () => {
    vi.mocked(authenticateStandalonePrincipal).mockResolvedValue({
      id: 'owner-id',
      isAnonymous: false,
    });
    vi.mocked(playRoutedAiTurn).mockResolvedValue({
      outcome: 'success',
      move: 4,
      turnId: 'turn-success',
      attempts: 2,
      provenance: [],
    });

    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-success',
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      outcome: 'success',
      move: 4,
      turnId: 'turn-success',
      attempts: 2,
    });
    expect(vi.mocked(runWithOrchestratorAccounting)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(playRoutedAiTurn)).toHaveBeenCalledTimes(1);
  });

  it('returns bounded-retry failure details without fabricating a move', async () => {
    vi.mocked(authenticateStandalonePrincipal).mockResolvedValue({
      id: 'owner-id',
      isAnonymous: false,
    });
    vi.mocked(playRoutedAiTurn).mockResolvedValue({
      outcome: 'failure',
      turnId: 'turn-failure',
      attempts: 3,
      reason: 'retry_exhausted',
      message: 'AI retries were exhausted before a legal move was returned.',
      provenance: [],
    });

    const response = await POST(
      request({
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-failure',
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      outcome: 'failure',
      turnId: 'turn-failure',
      attempts: 3,
      reason: 'retry_exhausted',
      message: 'AI retries were exhausted before a legal move was returned.',
    });
  });
});

