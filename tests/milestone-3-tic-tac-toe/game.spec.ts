import { describe, expect, it } from 'vitest';
import { getAIMove } from '@/lib/milestone-3-tic-tac-toe/ai';
import { transition, type TicTacToeState } from '@/lib/milestone-3-tic-tac-toe/engine';

const initialTwoPlayerState: TicTacToeState = {
  mode: 'two_player',
  board: ['', '', '', '', '', '', '', '', ''],
  result: 'in_progress',
  status: "X's turn",
  winner: '',
  currentPlayer: 'X',
};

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

  it('supports AI mode transitions and deterministic center-first move', () => {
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

    const aiIndex = getAIMove(state.board);
    expect(aiIndex).toBe(4);

    state = transition(state, { type: 'play', index: aiIndex! });
    expect(state.board[4]).toBe('O');
    expect(state.currentPlayer).toBe('X');
    expect(state.status).toBe("X's turn");

    const reset = transition(state, { type: 'reset' });
    expect(reset).toEqual({ ...initialTwoPlayerState, mode: 'vs_ai' });
  });
});
