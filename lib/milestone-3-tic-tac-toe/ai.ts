import type { GameState } from './engine';

const PREFERRED_ORDER: readonly number[] = [4, 0, 2, 6, 8, 1, 3, 5, 7];

export function chooseAiMove(state: GameState): number | null {
  if (state.currentPlayer !== 'O' || state.result !== 'in_progress') {
    return null;
  }

  for (const index of PREFERRED_ORDER) {
    if (state.board[index] === '') {
      return index;
    }
  }

  return null;
}
