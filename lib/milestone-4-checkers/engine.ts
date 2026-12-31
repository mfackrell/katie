export type Piece = '.' | 'r' | 'R' | 'b' | 'B';
export type Side = 'r' | 'b';
export type GameResult = 'in_progress' | 'win' | 'draw';
export type Position = [number, number];

export type Move = {
  from: Position;
  to: Position;
};

export type DrawState = {
  rep: number;
  idle: number;
};

export type GameState = {
  draw: DrawState;
  rows: string[];
  turn: Side;
  forced: Position | null;
  result: GameResult;
  status: string;
  winner: '' | Side;
};

export type MoveAction = {
  type: 'move';
  from: Position;
  to: Position;
};

export type LoadAction = {
  type: 'load';
  state: GameState;
};

export type ResetAction = {
  type: 'reset';
};

export type GameAction = MoveAction | LoadAction | ResetAction;

type InternalMove = Move & {
  capture: Position | null;
};

type RepetitionMeta = {
  seen: Record<string, number>;
};

type InternalState = GameState & {
  __checkersMeta__?: RepetitionMeta;
};

const BOARD_SIZE = 8;
const INITIAL_ROWS = [
  '.b.b.b.b',
  'b.b.b.b.',
  '.b.b.b.b',
  '........',
  '........',
  'r.r.r.r.',
  '.r.r.r.r',
  'r.r.r.r.',
] as const;

function initialStateBase(): GameState {
  return {
    draw: { rep: 1, idle: 0 },
    rows: [...INITIAL_ROWS],
    turn: 'r',
    forced: null,
    result: 'in_progress',
    status: 'Red to move',
    winner: '',
  };
}

function isPosition(value: unknown): value is Position {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 0 &&
    value[0] < BOARD_SIZE &&
    value[1] >= 0 &&
    value[1] < BOARD_SIZE
  );
}

function isPiece(value: unknown): value is Piece {
  return value === '.' || value === 'r' || value === 'R' || value === 'b' || value === 'B';
}

function isValidRows(rows: unknown): rows is string[] {
  if (!Array.isArray(rows) || rows.length !== BOARD_SIZE) {
    return false;
  }

  return rows.every((row) => {
    if (typeof row !== 'string' || row.length !== BOARD_SIZE) {
      return false;
    }

    for (let index = 0; index < row.length; index += 1) {
      if (!isPiece(row[index])) {
        return false;
      }
    }

    return true;
  });
}

export function isValidState(value: unknown): value is GameState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const state = value as Record<string, unknown>;
  const draw = state.draw;

  if (!draw || typeof draw !== 'object' || Array.isArray(draw)) {
    return false;
  }

  const drawRecord = draw as Record<string, unknown>;
  if (
    !Number.isInteger(drawRecord.rep) ||
    (drawRecord.rep as number) < 1 ||
    !Number.isInteger(drawRecord.idle) ||
    (drawRecord.idle as number) < 0
  ) {
    return false;
  }

  if (!isValidRows(state.rows)) {
    return false;
  }

  if (state.turn !== 'r' && state.turn !== 'b') {
    return false;
  }

  if (state.forced !== null && !isPosition(state.forced)) {
    return false;
  }

  if (state.result !== 'in_progress' && state.result !== 'win' && state.result !== 'draw') {
    return false;
  }

  if (typeof state.status !== 'string') {
    return false;
  }

  if (state.winner !== '' && state.winner !== 'r' && state.winner !== 'b') {
    return false;
  }

  return true;
}

function cloneState(state: GameState): GameState {
  return {
    draw: {
      rep: state.draw.rep,
      idle: state.draw.idle,
    },
    rows: [...state.rows],
    turn: state.turn,
    forced: state.forced ? [state.forced[0], state.forced[1]] : null,
    result: state.result,
    status: state.status,
    winner: state.winner,
  };
}

function colorName(side: Side): 'Red' | 'Black' {
  return side === 'r' ? 'Red' : 'Black';
}

function opposite(side: Side): Side {
  return side === 'r' ? 'b' : 'r';
}

function isRedPiece(piece: Piece): boolean {
  return piece === 'r' || piece === 'R';
}

function isBlackPiece(piece: Piece): boolean {
  return piece === 'b' || piece === 'B';
}

function ownsPiece(side: Side, piece: Piece): boolean {
  if (side === 'r') {
    return isRedPiece(piece);
  }
  return isBlackPiece(piece);
}

function isOpponentPiece(side: Side, piece: Piece): boolean {
  if (piece === '.') {
    return false;
  }
  return !ownsPiece(side, piece);
}

function isKing(piece: Piece): boolean {
  return piece === 'R' || piece === 'B';
}

function isMan(piece: Piece): boolean {
  return piece === 'r' || piece === 'b';
}

function forwardDelta(piece: Piece): number {
  if (piece === 'r') {
    return -1;
  }
  return 1;
}

function inBounds(row: number, col: number): boolean {
  return row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
}

function toMatrix(rows: ReadonlyArray<string>): Piece[][] {
  return rows.map((row) => row.split('') as Piece[]);
}

function toRows(matrix: ReadonlyArray<ReadonlyArray<Piece>>): string[] {
  return matrix.map((row) => row.join(''));
}

function movementDirections(piece: Piece): ReadonlyArray<readonly [number, number]> {
  if (piece === 'R' || piece === 'B') {
    return [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ];
  }

  const delta = forwardDelta(piece);
  return [
    [delta, -1],
    [delta, 1],
  ];
}

function pieceCaptureMoves(
  rows: ReadonlyArray<string>,
  row: number,
  col: number,
  piece: Piece,
  side: Side,
): InternalMove[] {
  const captures: InternalMove[] = [];

  for (const [rowDelta, colDelta] of movementDirections(piece)) {
    const middleRow = row + rowDelta;
    const middleCol = col + colDelta;
    const landingRow = row + rowDelta * 2;
    const landingCol = col + colDelta * 2;

    if (!inBounds(middleRow, middleCol) || !inBounds(landingRow, landingCol)) {
      continue;
    }

    const middlePiece = rows[middleRow][middleCol] as Piece;
    const landingPiece = rows[landingRow][landingCol] as Piece;

    if (!isOpponentPiece(side, middlePiece) || landingPiece !== '.') {
      continue;
    }

    captures.push({
      from: [row, col],
      to: [landingRow, landingCol],
      capture: [middleRow, middleCol],
    });
  }

  return captures;
}

function pieceSimpleMoves(
  rows: ReadonlyArray<string>,
  row: number,
  col: number,
  piece: Piece,
): InternalMove[] {
  const moves: InternalMove[] = [];

  for (const [rowDelta, colDelta] of movementDirections(piece)) {
    const landingRow = row + rowDelta;
    const landingCol = col + colDelta;

    if (!inBounds(landingRow, landingCol)) {
      continue;
    }

    if (rows[landingRow][landingCol] !== '.') {
      continue;
    }

    moves.push({
      from: [row, col],
      to: [landingRow, landingCol],
      capture: null,
    });
  }

  return moves;
}

function collectSidePositions(rows: ReadonlyArray<string>, side: Side): Position[] {
  const positions: Position[] = [];

  for (let row = 0; row < BOARD_SIZE; row += 1) {
    for (let col = 0; col < BOARD_SIZE; col += 1) {
      const piece = rows[row][col] as Piece;
      if (ownsPiece(side, piece)) {
        positions.push([row, col]);
      }
    }
  }

  return positions;
}

function legalMovesDetailed(state: GameState): InternalMove[] {
  if (state.result !== 'in_progress') {
    return [];
  }

  const side = state.turn;
  const rows = state.rows;

  const positions = state.forced
    ? [[state.forced[0], state.forced[1]] as Position]
    : collectSidePositions(rows, side);

  const captureMoves: InternalMove[] = [];
  for (const [row, col] of positions) {
    const piece = rows[row][col] as Piece;
    if (!ownsPiece(side, piece)) {
      continue;
    }
    captureMoves.push(...pieceCaptureMoves(rows, row, col, piece, side));
  }

  if (captureMoves.length > 0) {
    return captureMoves;
  }

  if (state.forced) {
    return [];
  }

  const simpleMoves: InternalMove[] = [];
  for (const [row, col] of positions) {
    const piece = rows[row][col] as Piece;
    if (!ownsPiece(side, piece)) {
      continue;
    }
    simpleMoves.push(...pieceSimpleMoves(rows, row, col, piece));
  }

  return simpleMoves;
}

export function legalMoves(state: GameState): Move[] {
  if (!isValidState(state)) {
    return [];
  }

  return legalMovesDetailed(state).map((move) => ({
    from: [move.from[0], move.from[1]],
    to: [move.to[0], move.to[1]],
  }));
}

function moveMatches(candidate: InternalMove, from: Position, to: Position): boolean {
  return (
    candidate.from[0] === from[0] &&
    candidate.from[1] === from[1] &&
    candidate.to[0] === to[0] &&
    candidate.to[1] === to[1]
  );
}

function shouldKing(piece: Piece, row: number): boolean {
  return (piece === 'r' && row === 0) || (piece === 'b' && row === BOARD_SIZE - 1);
}

function crown(piece: Piece): Piece {
  if (piece === 'r') {
    return 'R';
  }
  if (piece === 'b') {
    return 'B';
  }
  return piece;
}

function didUncrownedAdvance(piece: Piece, fromRow: number, toRow: number): boolean {
  if (!isMan(piece)) {
    return false;
  }
  if (piece === 'r') {
    return toRow < fromRow;
  }
  return toRow > fromRow;
}

function repetitionKey(state: Pick<GameState, 'rows' | 'turn' | 'forced'>): string {
  const forcedKey = state.forced ? `${state.forced[0]},${state.forced[1]}` : '-';
  return `${state.rows.join('/')}:${state.turn}:${forcedKey}`;
}

function readMeta(state: GameState): RepetitionMeta {
  const internal = state as InternalState;
  if (internal.__checkersMeta__ && typeof internal.__checkersMeta__ === 'object') {
    return internal.__checkersMeta__;
  }

  const key = repetitionKey(state);
  return {
    seen: {
      [key]: state.draw.rep,
    },
  };
}

function attachMeta(state: GameState, meta: RepetitionMeta): GameState {
  Object.defineProperty(state, '__checkersMeta__', {
    value: meta,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return state;
}

function seedMeta(state: GameState): GameState {
  const key = repetitionKey(state);
  const repCount = Number.isInteger(state.draw.rep) && state.draw.rep > 0 ? state.draw.rep : 1;
  return attachMeta(state, { seen: { [key]: repCount } });
}

function withUpdatedRepetition(previous: GameState, candidate: GameState): GameState {
  const priorMeta = readMeta(previous);
  const key = repetitionKey(candidate);
  const nextCount = (priorMeta.seen[key] ?? 0) + 1;
  const nextState: GameState = {
    ...candidate,
    draw: {
      rep: nextCount,
      idle: candidate.draw.idle,
    },
  };

  const nextMeta: RepetitionMeta = {
    seen: {
      ...priorMeta.seen,
      [key]: nextCount,
    },
  };

  return attachMeta(nextState, nextMeta);
}

export function createInitialState(): GameState {
  return seedMeta(initialStateBase());
}

function normalizeLoadedState(state: GameState): GameState {
  return seedMeta(cloneState(state));
}

function continueStatus(side: Side): string {
  return `${colorName(side)} must continue jump`;
}

function turnStatus(side: Side): string {
  return `${colorName(side)} to move`;
}

function winStatus(side: Side): string {
  return `${colorName(side)} wins`;
}

function applyMove(state: GameState, from: Position, to: Position): GameState {
  const candidates = legalMovesDetailed(state);
  const matched = candidates.find((candidate) => moveMatches(candidate, from, to));
  if (!matched) {
    return state;
  }

  const [fromRow, fromCol] = matched.from;
  const [toRow, toCol] = matched.to;
  const matrix = toMatrix(state.rows);
  const movedPiece = matrix[fromRow][fromCol];

  matrix[fromRow][fromCol] = '.';

  const isCapture = matched.capture !== null;
  if (matched.capture) {
    matrix[matched.capture[0]][matched.capture[1]] = '.';
  }

  const crownedThisMove = isMan(movedPiece) && shouldKing(movedPiece, toRow);
  const placedPiece = crownedThisMove ? crown(movedPiece) : movedPiece;
  matrix[toRow][toCol] = placedPiece;

  const nextRows = toRows(matrix);
  const nextIdle =
    isCapture || didUncrownedAdvance(movedPiece, fromRow, toRow)
      ? 0
      : state.draw.idle + 1;

  if (isCapture && !crownedThisMove) {
    const followCaptures = pieceCaptureMoves(nextRows, toRow, toCol, placedPiece, state.turn);
    if (followCaptures.length > 0) {
      const continuationState: GameState = {
        draw: { rep: 1, idle: nextIdle },
        rows: nextRows,
        turn: state.turn,
        forced: [toRow, toCol],
        result: 'in_progress',
        status: continueStatus(state.turn),
        winner: '',
      };
      return withUpdatedRepetition(state, continuationState);
    }
  }

  const nextTurn = opposite(state.turn);
  const candidate: GameState = {
    draw: { rep: 1, idle: nextIdle },
    rows: nextRows,
    turn: nextTurn,
    forced: null,
    result: 'in_progress',
    status: turnStatus(nextTurn),
    winner: '',
  };

  const repeated = withUpdatedRepetition(state, candidate);
  const opponentMoves = legalMovesDetailed(repeated);

  if (opponentMoves.length === 0) {
    return attachMeta(
      {
        ...repeated,
        result: 'win',
        status: winStatus(state.turn),
        winner: state.turn,
      },
      readMeta(repeated),
    );
  }

  if (repeated.draw.rep >= 3 || repeated.draw.idle >= 80) {
    return attachMeta(
      {
        ...repeated,
        result: 'draw',
        status: 'Draw',
        winner: '',
      },
      readMeta(repeated),
    );
  }

  return repeated;
}

export function transition(state: GameState, action: GameAction): GameState {
  if (!isValidState(state)) {
    return createInitialState();
  }

  if (action.type === 'reset') {
    return createInitialState();
  }

  if (action.type === 'load') {
    if (!isValidState(action.state)) {
      return state;
    }
    return normalizeLoadedState(action.state);
  }

  if (state.result !== 'in_progress') {
    return state;
  }

  if (!isPosition(action.from) || !isPosition(action.to)) {
    return state;
  }

  return applyMove(state, action.from, action.to);
}

