export type Mark = 'X' | 'O';
export type Cell = Mark | '';

export type GameState = {
  mode: 'two_player' | 'vs_ai';
  board: Cell[];
  result: 'in_progress' | 'win' | 'draw';
  status: string;
  winner: '' | Mark;
  currentPlayer: Mark;
};

export type GameAction =
  | { type: 'noop' }
  | { type: 'play'; index: number }
  | { type: 'reset' }
  | { type: 'reload' }
  | { type: 'setMode'; mode: 'two_player' | 'vs_ai' }
  | { type: 'aiPlayPending' };

export function legalMoves(board: ReadonlyArray<Cell>): number[] {
  const moves: number[] = [];
  for (let index = 0; index < board.length; index += 1) {
    if (board[index] === '') {
      moves.push(index);
    }
  }
  return moves;
}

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
    mode: 'two_player',
    board: Array<Cell>(9).fill(''),
    result: 'in_progress',
    status: "X's turn",
    winner: '',
    currentPlayer: 'X',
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
  if (action.type === 'noop') {
    return state;
  }

  if (action.type === 'reset' || action.type === 'reload') {
    return {
      ...createInitialState(),
      mode: state.mode,
    };
  }

  if (action.type === 'setMode') {
    return {
      ...createInitialState(),
      mode: action.mode,
    };
  }

  if (action.type === 'aiPlayPending') {
    return state;
  }

  if (state.result !== 'in_progress') {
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

  const winMark = findWinner(nextBoard);

  if (winMark) {
    return {
      ...state,
      board: nextBoard,
      result: 'win',
      status: `${winMark} wins`,
      winner: winMark,
      currentPlayer: winMark,
    };
  }

  const isDraw = legalMoves(nextBoard).length === 0;
  if (isDraw) {
    return {
      ...state,
      board: nextBoard,
      result: 'draw',
      status: 'Draw',
      winner: '',
      currentPlayer: state.currentPlayer,
    };
  }

  const nextPlayer: Mark = state.currentPlayer === 'X' ? 'O' : 'X';

  return {
    ...state,
    board: nextBoard,
    result: 'in_progress',
    status: `${nextPlayer}'s turn`,
    winner: '',
    currentPlayer: nextPlayer,
  };
}
