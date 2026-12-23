import { describe, expect, it } from 'vitest';
import { playRoutedAiTurn } from '@/lib/milestone-3-tic-tac-toe/ai';
import { createInitialState, transition, type GameState } from '@/lib/milestone-3-tic-tac-toe/engine';
import type { LlmProvider, ProviderResponse } from '@/lib/providers/types';

const initialTwoPlayerState: GameState = createInitialState();

type ProviderStep =
  | { type: 'response'; payload: ProviderResponse }
  | { type: 'error'; error: unknown };

function createProvider(steps: ProviderStep[], name: LlmProvider['name'] = 'openai'): LlmProvider {
  return {
    name,
    listModels: async () => ['router-test-model'],
    generate: async () => {
      const next = steps.shift();
      if (!next) {
        throw new Error('No mock provider steps remain.');
      }
      if (next.type === 'error') {
        throw next.error;
      }
      return next.payload;
    },
  };
}

function createDeps(provider: LlmProvider) {
  let now = 0;
  return {
    getProviders: () => [provider],
    selectProvider: async () => ({ provider, modelId: 'router-test-model', fallbackChain: [] }),
    now: () => {
      now += 25;
      return now;
    },
    randomUuid: () => 'fixed-request-id',
  } as const;
}

describe('milestone 3 tic-tac-toe engine', () => {
  it('plays legal moves, ignores occupied cells, and locks after win', () => {
    let state = structuredClone(initialTwoPlayerState);

    state = transition(state, { type: 'play', index: 0 });
    expect(state.board[0]).toBe('X');
    expect(state.status).toBe("O's turn");

    const afterIllegal = transition(state, { type: 'play', index: 0 });
    expect(afterIllegal).toEqual(state);

    state = transition(state, { type: 'play', index: 1 });
    state = transition(state, { type: 'play', index: 3 });
    state = transition(state, { type: 'play', index: 2 });
    state = transition(state, { type: 'play', index: 6 });

    expect(state.result).toBe('win');
    expect(state.winner).toBe('X');
    expect(state.status).toBe('X wins');

    const locked = transition(state, { type: 'play', index: 4 });
    expect(locked).toEqual(state);
  });

  it('detects draw', () => {
    let state = structuredClone(initialTwoPlayerState);

    const sequence = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    for (const index of sequence) {
      state = transition(state, { type: 'play', index });
    }

    expect(state.result).toBe('draw');
    expect(state.status).toBe('Draw');
    expect(state.winner).toBe('');
  });

  it('supports AI mode transitions and reset', () => {
    let state = transition(structuredClone(initialTwoPlayerState), {
      type: 'setMode',
      mode: 'vs_ai',
    });

    expect(state.mode).toBe('vs_ai');
    expect(state.status).toBe("X's turn");

    state = transition(state, { type: 'play', index: 0 });
    expect(state.board[0]).toBe('X');
    expect(state.currentPlayer).toBe('O');
    expect(state.status).toBe("O's turn");

    const reset = transition(state, { type: 'reset' });
    expect(reset).toEqual({ ...createInitialState(), mode: 'vs_ai' });
  });

  it('retries malformed and illegal AI outputs before accepting a legal move', async () => {
    const provider = createProvider([
      {
        type: 'response',
        payload: {
          text: 'not valid json',
          model: 'router-test-model',
          provider: 'openai',
          providerResponseId: 'attempt-1',
        },
      },
      {
        type: 'response',
        payload: {
          text: '{"move": 0}',
          model: 'router-test-model',
          provider: 'openai',
          providerResponseId: 'attempt-2',
        },
      },
      {
        type: 'response',
        payload: {
          text: '{"move": 4}',
          model: 'router-test-model',
          provider: 'openai',
          providerResponseId: 'attempt-3',
        },
      },
    ]);

    const result = await playRoutedAiTurn(
      {
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-retry-success',
        maxAttempts: 3,
      },
      createDeps(provider) as any,
    );

    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') {
      return;
    }

    expect(result.move).toBe(4);
    expect(result.attempts).toBe(3);
    expect(result.provenance).toHaveLength(3);
    expect(result.provenance[0].parseResult).toBe('malformed');
    expect(result.provenance[0].failureReason).toBe('structured_malformed');
    expect(result.provenance[1].parseResult).toBe('valid');
    expect(result.provenance[1].selectedMove).toBe(0);
    expect(result.provenance[1].legalMove).toBe(false);
    expect(result.provenance[1].outcome).toBe('retry');
    expect(result.provenance[1].failureReason).toBe('illegal_move');
    expect(result.provenance[2].outcome).toBe('success');
    expect(result.provenance[2].upstreamResponseId).toBe('attempt-3');
  });

  it('enforces bounded retries on repeated malformed outputs', async () => {
    const provider = createProvider([
      {
        type: 'response',
        payload: {
          text: 'move=2',
          model: 'router-test-model',
          provider: 'openai',
          providerResponseId: 'attempt-1',
        },
      },
      {
        type: 'response',
        payload: {
          text: 'still malformed',
          model: 'router-test-model',
          provider: 'openai',
          providerResponseId: 'attempt-2',
        },
      },
    ]);

    const result = await playRoutedAiTurn(
      {
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-retry-failure',
        maxAttempts: 2,
      },
      createDeps(provider) as any,
    );

    expect(result.outcome).toBe('failure');
    if (result.outcome !== 'failure') {
      return;
    }

    expect(result.reason).toBe('retry_exhausted');
    expect(result.attempts).toBe(2);
    expect(result.provenance[1].outcome).toBe('failure');
    expect(result.provenance[1].failureReason).toBe('structured_malformed');
  });

  it('returns provider failure for non-retryable provider errors', async () => {
    const provider = createProvider([
      {
        type: 'error',
        error: { status: 400, message: 'invalid request payload' },
      },
    ]);

    const result = await playRoutedAiTurn(
      {
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-provider-failure',
      },
      createDeps(provider) as any,
    );

    expect(result.outcome).toBe('failure');
    if (result.outcome !== 'failure') {
      return;
    }

    expect(result.reason).toBe('provider_failure');
    expect(result.attempts).toBe(1);
    expect(result.provenance).toHaveLength(1);
  });

  it('fails immediately when no providers are available', async () => {
    const result = await playRoutedAiTurn(
      {
        board: ['X', '', '', '', '', '', '', '', ''],
        legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
        turnId: 'turn-no-providers',
      },
      {
        getProviders: () => [],
        selectProvider: async () => {
          throw new Error('should not be called');
        },
        now: () => Date.now(),
        randomUuid: () => 'unused-request-id',
      } as any,
    );

    expect(result.outcome).toBe('failure');
    if (result.outcome !== 'failure') {
      return;
    }

    expect(result.reason).toBe('no_providers');
    expect(result.attempts).toBe(0);
    expect(result.provenance).toEqual([]);
  });
});
