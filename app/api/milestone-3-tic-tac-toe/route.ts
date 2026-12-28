import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { playRoutedAiTurn } from '@/lib/milestone-3-tic-tac-toe/ai';
import { legalMoves as deriveLegalMoves, type Cell } from '@/lib/milestone-3-tic-tac-toe/engine';
import {
  authenticateStandalonePrincipal,
  SessionVerificationUnavailable,
  StandaloneAuthorizationError,
} from '@/lib/standalone-accounting/auth';
import { runWithOrchestratorAccounting } from '@/lib/standalone-accounting/context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 25;

const noStoreHeaders = { 'Cache-Control': 'no-store, private' };

const boardCell = z.union([z.literal(''), z.literal('X'), z.literal('O')]);
const requestSchema = z
  .object({
    board: z.array(boardCell).length(9),
    legalMoves: z.array(z.number().int().min(0).max(8)).min(1).max(9),
    turnId: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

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

function normalizedMoves(moves: number[]): number[] {
  return [...new Set(moves)].sort((left, right) => left - right);
}

function hasWinner(board: Cell[]): boolean {
  return WIN_LINES.some(([first, second, third]) => {
    const mark = board[first];
    return mark !== '' && mark === board[second] && mark === board[third];
  });
}

function isValidOTurn(board: Cell[]): boolean {
  const xCount = board.filter((cell) => cell === 'X').length;
  const oCount = board.filter((cell) => cell === 'O').length;
  return xCount === oCount + 1;
}

export async function POST(request: NextRequest) {
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { outcome: 'failure', reason: 'invalid_request', message: 'Board payload is invalid.' },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const expectedLegalMoves = deriveLegalMoves(parsed.data.board);
  if (normalizedMoves(expectedLegalMoves).join(',') !== normalizedMoves(parsed.data.legalMoves).join(',')) {
    return NextResponse.json(
      {
        outcome: 'failure',
        reason: 'invalid_request',
        message: 'Legal move list does not match the submitted board state.',
      },
      { status: 400, headers: noStoreHeaders },
    );
  }

  if (!isValidOTurn(parsed.data.board) || hasWinner(parsed.data.board)) {
    return NextResponse.json(
      {
        outcome: 'failure',
        reason: 'invalid_request',
        message: 'AI turns are allowed only for non-terminal O turns.',
      },
      { status: 400, headers: noStoreHeaders },
    );
  }

  try {
    const principal = await authenticateStandalonePrincipal(request);
    if (principal.isAnonymous) {
      return NextResponse.json(
        {
          outcome: 'auth_required',
          reason: 'owner_session_required',
          message: 'AI opponent requires an authenticated owner session.',
        },
        { status: 403, headers: noStoreHeaders },
      );
    }

    const turnId =
      parsed.data.turnId ??
      `${parsed.data.board.join('') || 'empty'}-${parsed.data.legalMoves.join('-')}-${crypto.randomUUID().slice(0, 8)}`;

    const result = await runWithOrchestratorAccounting(() =>
      playRoutedAiTurn({
        board: parsed.data.board,
        legalMoves: expectedLegalMoves,
        turnId,
        requestId: request.headers.get('x-request-id') ?? undefined,
        signal: request.signal,
      }),
    );

    if (result.outcome === 'success') {
      return NextResponse.json(
        {
          outcome: 'success',
          move: result.move,
          turnId: result.turnId,
          attempts: result.attempts,
        },
        { headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      {
        outcome: 'failure',
        turnId: result.turnId,
        attempts: result.attempts,
        reason: result.reason,
        message: result.message,
      },
      { headers: noStoreHeaders },
    );
  } catch (error) {
    if (error instanceof SessionVerificationUnavailable) {
      return NextResponse.json(
        {
          outcome: 'failure',
          reason: 'session_unavailable',
          message: 'Session verification is temporarily unavailable.',
        },
        { status: 503, headers: noStoreHeaders },
      );
    }

    if (error instanceof StandaloneAuthorizationError) {
      return NextResponse.json(
        {
          outcome: 'auth_required',
          reason: 'owner_session_required',
          message: 'AI opponent requires an authenticated owner session.',
        },
        { status: 401, headers: noStoreHeaders },
      );
    }

    return NextResponse.json(
      {
        outcome: 'failure',
        reason: 'internal_error',
        message: 'AI move generation failed unexpectedly.',
      },
      { status: 500, headers: noStoreHeaders },
    );
  }
}
