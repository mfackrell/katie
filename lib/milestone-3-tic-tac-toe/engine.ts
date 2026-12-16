export type Mark = 'X' | 'O';
export type Cell = Mark | '';

export type GameState = {
  board: Cell[];
  currentPlayer: Mark;
  winner: Mark | null;
  isDraw: boolean;
};

export type GameAction = {
  type: 'play';
  index: number;
};

const WIN_LINES: ReadonlyArray<ReadonlyArray<number>> = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function createInitialState(): GameState {
  return {
    board: Array<Cell>(9).fill(''),
    currentPlayer: 'X',
    winner: null,
    isDraw: false,
  };
}

function findWinner(board: Cell[]): Mark | null {
  for (const [a, b, c] of WIN_LINES) {
    const mark = board[a];
    if (mark !== '' && mark === board[b] && mark === board[c]) {
      return mark;
    }
  }
  return null;
}

export function transition(state: GameState, action: GameAction): GameState {
  if (action.type !== 'play') {
    return state;
  }

  if (state.winner || state.isDraw) {
    return state;
  }

  if (action.index < 0 || action.index > 8) {
    return state;
  }

  if (state.board[action.index] !== '') {
    return state;
  }

  const nextBoard = [...state.board];
  nextBoard[action.index] = state.currentPlayer;

  const winner = findWinner(nextBoard);
  const isDraw = !winner && nextBoard.every((cell) => cell !== '');

  return {
    board: nextBoard,
    currentPlayer: winner || isDraw ? state.currentPlayer : state.currentPlayer === 'X' ? 'O' : 'X',
    winner,
    isDraw,
  };
}
