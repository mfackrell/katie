import { NextRequest, NextResponse } from 'next/server';
import { type Cell, legalMoves as computeLegalMoves } from '../../../lib/milestone-3-tic-tac-toe/engine';
import { getAvailableProviders } from '../../../lib/providers';
import { ProviderResponseError, assertProviderOutput } from '../../../lib/providers/response-errors';
import type { ProviderResponse } from '../../../lib/providers/types';
import { chooseProvider } from '../../../lib/router/master-router';
import {
  SessionVerificationUnavailable,
  StandaloneAuthorizationError,
  authenticateStandalonePrincipal,
} from '../../../lib/standalone-accounting/auth';
import { runWithOrchestratorAccounting } from '../../../lib/standalone-accounting/context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const noStore = { 'Cache-Control': 'no-store, private' };
const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 8_000;
const TURN_TIMEOUT_MS = 20_000;
const BOARD_SIZE = 9;

type TurnRequest = {
  board: Cell[];
  legalMoves: number[];
};

type AttemptLegality = 'valid' | 'malformed' | 'illegal' | 'provider_failure' | 'routing_failure';

type AttemptEvidence = {
  turnId: string;
  attempt: number;
  routingRequestId: string;
  provider: string | null;
  model: string | null;
  upstreamRequestId: string | null;
  legality: AttemptLegality;
  move: number | null;
  retryable: boolean;
  reason: string;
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

function isCell(value: unknown): value is Cell {
  return value === '' || value === 'X' || value === 'O';
}

function hasWinner(board: ReadonlyArray<Cell>): boolean {
  return WIN_LINES.some(([a, b, c]) => {
    const mark = board[a];
    return mark !== '' && mark === board[b] && mark === board[c];
  });
}

function sortedMoves(values: ReadonlyArray<number>): number[] {
  return [...values].sort((left, right) => left - right);
}

function equalMoveSets(left: ReadonlyArray<number>, right: ReadonlyArray<number>): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const leftSorted = sortedMoves(left);
  const rightSorted = sortedMoves(right);
  return leftSorted.every((value, index) => value === rightSorted[index]);
}

function parseRequestBody(value: unknown): { ok: true; payload: TurnRequest } | { ok: false; reason: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const payload = value as Record<string, unknown>;
  const boardRaw = payload.board;
  const legalMovesRaw = payload.legalMoves;

  if (!Array.isArray(boardRaw) || boardRaw.length !== BOARD_SIZE || !boardRaw.every(isCell)) {
    return { ok: false, reason: 'invalid_board' };
  }

  if (!Array.isArray(legalMovesRaw)) {
    return { ok: false, reason: 'invalid_legal_moves' };
  }

  const legalMoveSet = new Set<number>();
  for (const move of legalMovesRaw) {
    if (!Number.isInteger(move) || move < 0 || move > BOARD_SIZE - 1) {
      return { ok: false, reason: 'invalid_legal_moves' };
    }

    if (legalMoveSet.has(move)) {
      return { ok: false, reason: 'duplicate_legal_moves' };
    }

    legalMoveSet.add(move);
  }

  const board = [...boardRaw];
  const legalMoves = [...legalMoveSet];
  const boardLegalMoves = computeLegalMoves(board);

  if (!equalMoveSets(legalMoves, boardLegalMoves)) {
    return { ok: false, reason: 'legal_moves_mismatch' };
  }

  const xCount = board.filter((cell) => cell === 'X').length;
  const oCount = board.filter((cell) => cell === 'O').length;
  if (xCount !== oCount + 1) {
    return { ok: false, reason: 'board_not_o_turn' };
  }

  if (hasWinner(board)) {
    return { ok: false, reason: 'board_already_won' };
  }

  if (boardLegalMoves.length === 0) {
    return { ok: false, reason: 'no_legal_moves' };
  }

  return { ok: true, payload: { board, legalMoves: sortedMoves(legalMoves) } };
}

function removeCodeFence(text: string): string {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : text.trim();
}

function parseStructuredMove(text: string): { ok: true; move: number } | { ok: false; reason: string } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty_text' };
  }

  const candidates = [trimmed, removeCodeFence(trimmed)];
  const braceStart = trimmed.indexOf('{');
  const braceEnd = trimmed.lastIndexOf('}');
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(trimmed.slice(braceStart, braceEnd + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }

      const record = parsed as Record<string, unknown>;
      if (!Number.isInteger(record.move)) {
        return { ok: false, reason: 'schema_invalid_move' };
      }

      return { ok: true, move: record.move as number };
    } catch {
      continue;
    }
  }

  return { ok: false, reason: 'malformed_json' };
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof ProviderResponseError) {
    return error.retryable;
  }

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return true;
  }

  const maybeRetryable = error as { retryable?: unknown };
  return maybeRetryable?.retryable === true;
}

function providerFailureReason(error: unknown): string {
  if (error instanceof ProviderResponseError) {
    return `provider_${error.code.toLowerCase()}`;
  }

  if (error instanceof Error && error.name === 'AbortError') {
    return 'attempt_timeout';
  }

  return 'provider_request_failed';
}

function aiPrompt(board: ReadonlyArray<Cell>, legalMoves: ReadonlyArray<number>): string {
  return [
    'You are playing Tic-Tac-Toe as O.',
    'Board cells are indices 0..8 laid out row-major.',
    `Current board: ${JSON.stringify(board)}`,
    `Legal moves for O: ${JSON.stringify(legalMoves)}`,
    'Return strict JSON only with one key: {"move": <legal integer index>}.',
    'No markdown, no explanation, no additional keys.',
  ].join('\n');
}

function outcomeFailure(turnId: string, reason: string, attempts: AttemptEvidence[], status = 200): NextResponse {
  console.warn('[TicTacToe AI] turn_failed', { turnId, reason, attempts });
  return NextResponse.json(
    {
      outcome: 'failure',
      reason,
      turnId,
      attempts,
    },
    { status, headers: noStore },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await authenticateStandalonePrincipal(request);
    if (principal.isAnonymous) {
      return NextResponse.json(
        { outcome: 'auth_required', reason: 'owner_required' },
        { status: 403, headers: noStore },
      );
    }

    const owner = process.env.KATIE_OWNER_AUTH_USER_ID;
    if (owner && principal.id !== owner) {
      return NextResponse.json(
        { outcome: 'auth_required', reason: 'owner_required' },
        { status: 403, headers: noStore },
      );
    }
  } catch (error) {
    if (error instanceof SessionVerificationUnavailable) {
      return NextResponse.json(
        { outcome: 'auth_required', reason: 'session_verification_unavailable' },
        { status: 503, headers: noStore },
      );
    }

    if (error instanceof StandaloneAuthorizationError) {
      return NextResponse.json(
        { outcome: 'auth_required', reason: 'auth_required' },
        { status: error.status ?? 401, headers: noStore },
      );
    }

    return NextResponse.json(
      { outcome: 'auth_required', reason: 'auth_required' },
      { status: 401, headers: noStore },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { outcome: 'failure', reason: 'invalid_json' },
      { status: 400, headers: noStore },
    );
  }

  const parsedBody = parseRequestBody(body);
  if (!parsedBody.ok) {
    return NextResponse.json(
      { outcome: 'failure', reason: parsedBody.reason },
      { status: 400, headers: noStore },
    );
  }

  const providers = getAvailableProviders();
  if (providers.length === 0) {
    return NextResponse.json(
      { outcome: 'failure', reason: 'no_available_providers' },
      { status: 503, headers: noStore },
    );
  }

  const turnId = crypto.randomUUID();
  const attempts: AttemptEvidence[] = [];
  const deadlineAt = Date.now() + TURN_TIMEOUT_MS;
  const prompt = aiPrompt(parsedBody.payload.board, parsedBody.payload.legalMoves);
  const routingContext = [
    'Game move selection request for the browser tic-tac-toe opponent.',
    `Turn id: ${turnId}`,
    `Board: ${JSON.stringify(parsedBody.payload.board)}`,
    `Legal moves: ${JSON.stringify(parsedBody.payload.legalMoves)}`,
  ].join('\n');

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const routingRequestId = `${turnId}:attempt-${attempt}`;
    const attemptRecord: AttemptEvidence = {
      turnId,
      attempt,
      routingRequestId,
      provider: null,
      model: null,
      upstreamRequestId: null,
      legality: 'routing_failure',
      move: null,
      retryable: false,
      reason: 'unknown',
    };

    try {
      const routingDecision = await runWithOrchestratorAccounting(() =>
        chooseProvider(prompt, routingContext, providers, {
          routingRequestId,
        }),
      );

      attemptRecord.provider = routingDecision.provider.name;
      attemptRecord.model = routingDecision.modelId;

      const attemptTimeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
      const signal = request.signal
        ? AbortSignal.any([request.signal, attemptTimeout])
        : attemptTimeout;

      const providerResult = await runWithOrchestratorAccounting(() =>
        routingDecision.provider.generate({
          name: 'tic-tac-toe-opponent',
          persona: 'Return strict JSON only with the legal move index.',
          summary: '',
          user: prompt,
          history: [],
          modelId: routingDecision.modelId,
          signal,
        }),
      );

      attemptRecord.upstreamRequestId = providerResult.providerResponseId ?? null;
      assertProviderOutput(providerResult);

      const moveParsing = parseStructuredMove(providerResult.text);
      if (!moveParsing.ok) {
        attemptRecord.legality = 'malformed';
        attemptRecord.retryable = true;
        attemptRecord.reason = moveParsing.reason;
        attempts.push(attemptRecord);
        console.info('[TicTacToe AI] attempt', attemptRecord);
        if (attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
          continue;
        }
        return outcomeFailure(turnId, 'retry_exhausted', attempts);
      }

      if (!parsedBody.payload.legalMoves.includes(moveParsing.move)) {
        attemptRecord.legality = 'illegal';
        attemptRecord.retryable = true;
        attemptRecord.reason = 'move_not_legal';
        attemptRecord.move = moveParsing.move;
        attempts.push(attemptRecord);
        console.info('[TicTacToe AI] attempt', attemptRecord);
        if (attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
          continue;
        }
        return outcomeFailure(turnId, 'retry_exhausted', attempts);
      }

      attemptRecord.legality = 'valid';
      attemptRecord.retryable = false;
      attemptRecord.reason = 'ok';
      attemptRecord.move = moveParsing.move;
      attempts.push(attemptRecord);

      const provenance = {
        turnId,
        provider: providerResult.provider,
        model: providerResult.model,
        upstreamRequestId: providerResult.providerResponseId ?? null,
      };

      console.info('[TicTacToe AI] turn_success', { turnId, move: moveParsing.move, attempts, provenance });
      return NextResponse.json(
        {
          outcome: 'success',
          move: moveParsing.move,
          turnId,
          attempts,
          provenance,
        },
        { status: 200, headers: noStore },
      );
    } catch (error) {
      const retryable = isRetryableError(error);
      attemptRecord.legality = attemptRecord.provider ? 'provider_failure' : 'routing_failure';
      attemptRecord.retryable = retryable;
      attemptRecord.reason = providerFailureReason(error);
      attempts.push(attemptRecord);
      console.warn('[TicTacToe AI] attempt_error', attemptRecord);

      if (retryable && attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
        continue;
      }

      return outcomeFailure(turnId, retryable ? 'retry_exhausted' : 'provider_error', attempts);
    }
  }

  return outcomeFailure(crypto.randomUUID(), 'retry_exhausted', []);
}

export type TicTacToeAiAttemptEvidence = AttemptEvidence;
export type TicTacToeAiProviderResult = ProviderResponse;
