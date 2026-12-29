import { describe, expect, it } from 'vitest';
import {
  createAiTurnId,
  listLegalMoves,
  parseAiTurnHttpResult,
} from '../../lib/milestone-3-tic-tac-toe/ai';
import { createInitialState, transition, type GameState } from '../../lib/milestone-3-tic-tac-toe/engine';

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

  it('maps HTTP auth responses to explicit auth_required UI outcomes', () => {
    const parsed = parseAiTurnHttpResult(401, { error: 'Katie session required.' }, 'turn-123');
    expect(parsed.outcome).toBe('auth_required');
    if (parsed.outcome !== 'auth_required') {
      return;
    }
    expect(parsed.turnId).toBe('turn-123');
    expect(parsed.status).toBe(401);
  });

  it('maps HTTP success responses to structured move payloads', () => {
    const parsed = parseAiTurnHttpResult(200, {
      outcome: 'success',
      turnId: 'turn-200',
      move: 4,
      provider: 'openai',
      model: 'gpt-5',
      attempts: [],
    }, 'fallback-turn');

    expect(parsed.outcome).toBe('success');
    if (parsed.outcome !== 'success') {
      return;
    }
    expect(parsed.move).toBe(4);
    expect(parsed.turnId).toBe('turn-200');
    expect(parsed.provider).toBe('openai');
    expect(parsed.model).toBe('gpt-5');
  });

  it('maps HTTP failure responses to explicit failure outcomes', () => {
    const parsed = parseAiTurnHttpResult(502, {
      outcome: 'failure',
      turnId: 'turn-502',
      message: 'AI move selection failed.',
      attempts: [],
    }, 'fallback-turn');

    expect(parsed.outcome).toBe('failure');
    if (parsed.outcome !== 'failure') {
      return;
    }
    expect(parsed.turnId).toBe('turn-502');
    expect(parsed.message).toContain('AI move selection failed');
  });
});
