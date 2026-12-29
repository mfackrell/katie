import { describe, expect, it } from 'vitest';
import {
  createAiTurnId,
  listLegalMoves,
  parseAiTurnHttpResult,
} from '../../lib/milestone-3-tic-tac-toe/ai';
import { createInitialState, transition, type GameState } from '../../lib/milestone-3-tic-tac-toe/engine';
import { extractMoveFromProviderText, resolveMoveWithRetries } from '../../app/api/milestone-3-tic-tac-toe/route';
import { ProviderResponseError } from '../../lib/providers/response-errors';

const initialTwoPlayerState: GameState = createInitialState();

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

  it('supports AI mode transitions and reset behavior', () => {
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

  it('derives legal moves from board state', () => {
    const state = transition(transition(structuredClone(initialTwoPlayerState), { type: 'play', index: 0 }), {
      type: 'play',
      index: 4,
    });
    expect(listLegalMoves(state.board)).toEqual([1, 2, 3, 5, 6, 7, 8]);
  });

  it('parses structured AI responses from raw and fenced JSON', () => {
    expect(extractMoveFromProviderText('{"move":4}')).toBe(4);
    expect(extractMoveFromProviderText('```json\n{"move":2}\n```')).toBe(2);
    expect(extractMoveFromProviderText('not json')).toBeNull();
  });

  it('retries malformed and illegal routed AI output before succeeding', async () => {
    const turnId = createAiTurnId();
    let generationCall = 0;

    const result = await resolveMoveWithRetries({
      turnId,
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      executeAttempt: async () => {
        generationCall += 1;
        if (generationCall === 1) {
          return {
            provider: 'openai',
            model: 'gpt-test',
            upstreamRequestId: 'upstream-1',
            responseText: 'no-json',
          };
        }
        if (generationCall === 2) {
          return {
            provider: 'openai',
            model: 'gpt-test',
            upstreamRequestId: 'upstream-2',
            responseText: '{"move": 0}',
          };
        }
        return {
          provider: 'openai',
          model: 'gpt-test',
          upstreamRequestId: 'upstream-3',
          responseText: '{"move": 4}',
        };
      },
    });

    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') {
      return;
    }
    expect(result.move).toBe(4);
    expect(result.attempts).toHaveLength(3);
    expect(result.attempts[0].legality).toBe('malformed');
    expect(result.attempts[1].legality).toBe('illegal');
    expect(result.attempts[2].legality).toBe('valid');
  });

  it('enforces bounded retries and exposes failure without fabricating a move', async () => {
    const result = await resolveMoveWithRetries({
      turnId: createAiTurnId(),
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      maxAttempts: 2,
      executeAttempt: async () => ({
        provider: 'openai',
        model: 'gpt-test',
        upstreamRequestId: null,
        responseText: '{"move": 0}',
      }),
    });

    expect(result.outcome).toBe('failure');
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[1].outcome).toBe('failed');
  });

  it('retries retryable provider errors and stops on terminal provider errors', async () => {
    let callCount = 0;
    const retryable = await resolveMoveWithRetries({
      turnId: createAiTurnId(),
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      maxAttempts: 3,
      executeAttempt: async () => {
        callCount += 1;
        if (callCount === 1) {
          throw new ProviderResponseError('temporary empty response', true, 'EMPTY_RESPONSE');
        }
        return {
          provider: 'openai',
          model: 'gpt-test',
          upstreamRequestId: 'upstream-2',
          responseText: '{"move": 5}',
        };
      },
    });
    expect(retryable.outcome).toBe('success');
    expect(retryable.attempts).toHaveLength(2);

    const terminal = await resolveMoveWithRetries({
      turnId: createAiTurnId(),
      board: ['X', '', '', '', '', '', '', '', ''],
      legalMoves: [1, 2, 3, 4, 5, 6, 7, 8],
      maxAttempts: 3,
      executeAttempt: async () => {
        throw new ProviderResponseError('refusal', false, 'PROVIDER_REFUSAL');
      },
    });
    expect(terminal.outcome).toBe('failure');
    expect(terminal.attempts).toHaveLength(1);
    expect(terminal.attempts[0].outcome).toBe('failed');
  });

  it('maps HTTP auth responses to explicit auth_required UI outcomes', () => {
    const parsed = parseAiTurnHttpResult(401, { error: 'Katie session required.' }, 'turn-123');
    expect(parsed.outcome).toBe('auth_required');
    if (parsed.outcome !== 'auth_required') {
      return;
    }
    expect(parsed.turnId).toBe('turn-123');
    expect(parsed.status).toBe(401);
  });
});
