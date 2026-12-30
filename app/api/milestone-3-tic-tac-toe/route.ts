import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAvailableProviders } from '@/lib/providers';
import { chooseProvider } from '@/lib/router/master-router';
import { authenticateStandalonePrincipal, StandaloneAuthorizationError } from '@/lib/standalone-accounting/auth';
import { runWithOrchestratorAccounting } from '@/lib/standalone-accounting/context';
import { assertProviderOutput, ProviderResponseError } from '@/lib/providers/response-errors';
import type { ProviderResponse } from '@/lib/providers/types';
import type { Cell } from '@/lib/milestone-3-tic-tac-toe/engine';
import { createAiTurnId, listLegalMoves, type AiAttemptRecord } from '@/lib/milestone-3-tic-tac-toe/ai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 40;

const noStoreHeaders = { 'Cache-Control': 'no-store, private' };
const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 7_000;
const ROUTING_TIMEOUT_MS = 5_000;

const requestSchema = z.object({
  board: z.array(z.union([z.literal(''), z.literal('X'), z.literal('O')])).length(9),
  legalMoves: z.array(z.number().int().min(0).max(8)).min(1),
  turnId: z.string().trim().min(1).max(120).optional(),
}).strict();

type ParsedRequest = z.infer<typeof requestSchema>;

type AttemptGenerationResult = {
  provider: string;
  model: string;
  upstreamRequestId: string | null;
  responseText: string;
};

type AttemptExecutor = (params: {
  attempt: number;
  routingRequestId: string;
  board: Cell[];
  legalMoves: number[];
}) => Promise<AttemptGenerationResult>;

type RoutedMoveResult =
  | { outcome: 'success'; move: number; provider: string; model: string; attempts: AiAttemptRecord[] }
  | { outcome: 'failure'; reason: string; attempts: AiAttemptRecord[] };

function boardWinner(board: Cell[]): 'X' | 'O' | null {
  const winLines: ReadonlyArray<ReadonlyArray<number>> = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];

  for (const [a, b, c] of winLines) {
    const mark = board[a];
    if (mark !== '' && mark === board[b] && mark === board[c]) {
      return mark;
    }
  }

  return null;
}

function withMove(board: Cell[], index: number, mark: 'X' | 'O'): Cell[] {
  const nextBoard = [...board];
  nextBoard[index] = mark;
  return nextBoard;
}

function immediateWinningMoves(board: Cell[], mark: 'X' | 'O'): number[] {
  return listLegalMoves(board)
    .filter((index) => boardWinner(withMove(board, index, mark)) === mark);
}

function moveAllowsAvoidableImmediateLoss(board: Cell[], legalMoves: number[], move: number): boolean {
  const candidateBoard = withMove(board, move, 'O');
  if (boardWinner(candidateBoard) === 'O') {
    return false;
  }

  const xImmediateWins = immediateWinningMoves(candidateBoard, 'X');
  if (xImmediateWins.length === 0) {
    return false;
  }

  for (const alternativeMove of legalMoves) {
    if (alternativeMove === move) {
      continue;
    }

    const alternativeBoard = withMove(board, alternativeMove, 'O');
    if (boardWinner(alternativeBoard) === 'O') {
      return false;
    }

    if (immediateWinningMoves(alternativeBoard, 'X').length === 0) {
      return true;
    }
  }

  return false;
}

function validateBoardAndMoves(payload: ParsedRequest): string | null {
  const { board, legalMoves } = payload;

  if (new Set(legalMoves).size !== legalMoves.length) {
    return 'legalMoves must be unique.';
  }

  const derivedLegalMoves = listLegalMoves(board as Cell[]);
  const sortedProvided = [...legalMoves].sort((a, b) => a - b);
  const sortedDerived = [...derivedLegalMoves].sort((a, b) => a - b);

  if (sortedProvided.length !== sortedDerived.length || sortedProvided.some((value, index) => value !== sortedDerived[index])) {
    return 'legalMoves must exactly match empty board cells.';
  }

  const xCount = board.filter((cell) => cell === 'X').length;
  const oCount = board.filter((cell) => cell === 'O').length;
  if (xCount !== oCount + 1) {
    return 'Board state must represent an O turn.';
  }

  const winner = boardWinner(board as Cell[]);
  if (winner) {
    return 'Board state is already terminal.';
  }

  if (derivedLegalMoves.length === 0) {
    return 'No legal moves remain.';
  }

  return null;
}

function safeFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown failure');
  return raw
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/(?:Bearer\s+|sk-)[A-Za-z0-9._-]+/gi, '[credential]')
    .slice(0, 220);
}

function isRetryableFailure(error: unknown): boolean {
  if (error instanceof ProviderResponseError) {
    return error.retryable;
  }

  const text = safeFailureReason(error);
  return /(timeout|timed out|temporar|temporary|network|econn|429|rate.?limit|overload|unavailable|503)/i.test(text);
}

function extractJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (trimmed) {
    candidates.push(trimmed);
  }

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim());
  }

  const objectMatch = text.match(/\{[\s\S]*\}/);
  if (objectMatch?.[0]) {
    candidates.push(objectMatch[0].trim());
  }

  return [...new Set(candidates.filter(Boolean))];
}

function extractMoveFromProviderText(text: string): number | null {
  for (const candidate of extractJsonCandidates(text)) {
    try {
      const parsed = JSON.parse(candidate) as { move?: unknown };
      if (typeof parsed.move === 'number' && Number.isInteger(parsed.move) && parsed.move >= 0 && parsed.move <= 8) {
        return parsed.move;
      }
    } catch {
      continue;
    }
  }

  return null;
}

function createMovePrompt(board: Cell[], legalMoves: number[]): string {
  return [
    'Select one legal tic-tac-toe move for O.',
    'Play competitively: maximize result for O (win > draw > loss) and avoid blunders that allow X to win next turn when a safer legal move exists.',
    'Board cells are indexed 0-8 in row-major order.',
    `Board: ${JSON.stringify(board)}`,
    `Legal moves: ${legalMoves.join(', ')}`,
    'Return ONLY strict JSON with this schema: {"move": <integer from legal moves>}.',
  ].join('\n');
}

function createRoutingContext(board: Cell[], legalMoves: number[]): string {
  return [
    'Task: choose a legal O move for tic-tac-toe.',
    'Objective: maximize O result (win > draw > loss) and avoid immediate-loss blunders when a safer legal move exists.',
    `Board: ${JSON.stringify(board)}`,
    `Legal moves: ${legalMoves.join(', ')}`,
    'Required output: strict JSON object with integer move.',
  ].join('\n');
}

function logAttempt(record: AiAttemptRecord): void {
  console.info('[Milestone3 TicTacToe AI Attempt]', {
    turnId: record.turnId,
    attempt: record.attempt,
    routingRequestId: record.routingRequestId,
    provider: record.provider ?? null,
    model: record.model ?? null,
    upstreamRequestId: record.upstreamRequestId ?? null,
    legality: record.legality,
    retryable: record.retryable,
    outcome: record.outcome,
    move: record.move ?? null,
    failureReason: record.failureReason ?? null,
  });
}

async function resolveMoveWithRetries(params: {
  turnId: string;
  board: Cell[];
  legalMoves: number[];
  maxAttempts?: number;
  executeAttempt: AttemptExecutor;
}): Promise<RoutedMoveResult> {
  const maxAttempts = params.maxAttempts ?? MAX_ATTEMPTS;
  const attempts: AiAttemptRecord[] = [];
  let lastFailureReason = 'AI move selection failed.';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const routingRequestId = `${params.turnId}:attempt-${attempt}`;

    try {
      const generated = await params.executeAttempt({
        attempt,
        routingRequestId,
        board: params.board,
        legalMoves: params.legalMoves,
      });

      const move = extractMoveFromProviderText(generated.responseText);
      if (move === null) {
        const record: AiAttemptRecord = {
          turnId: params.turnId,
          attempt,
          routingRequestId,
          provider: generated.provider,
          model: generated.model,
          upstreamRequestId: generated.upstreamRequestId,
          legality: 'malformed',
          retryable: true,
          outcome: attempt < maxAttempts ? 'retry' : 'failed',
          failureReason: 'Provider response did not contain a valid JSON move.',
        };
        attempts.push(record);
        logAttempt(record);
        lastFailureReason = record.failureReason ?? lastFailureReason;
        continue;
      }

      if (!params.legalMoves.includes(move)) {
        const record: AiAttemptRecord = {
          turnId: params.turnId,
          attempt,
          routingRequestId,
          provider: generated.provider,
          model: generated.model,
          upstreamRequestId: generated.upstreamRequestId,
          legality: 'illegal',
          retryable: true,
          outcome: attempt < maxAttempts ? 'retry' : 'failed',
          move,
          failureReason: 'Provider selected a move outside legalMoves.',
        };
        attempts.push(record);
        logAttempt(record);
        lastFailureReason = record.failureReason ?? lastFailureReason;
        continue;
      }

      if (moveAllowsAvoidableImmediateLoss(params.board, params.legalMoves, move)) {
        const record: AiAttemptRecord = {
          turnId: params.turnId,
          attempt,
          routingRequestId,
          provider: generated.provider,
          model: generated.model,
          upstreamRequestId: generated.upstreamRequestId,
          legality: 'illegal',
          retryable: true,
          outcome: attempt < maxAttempts ? 'retry' : 'failed',
          move,
          failureReason: 'Provider selected a move that allows an immediate X win while safer legal alternatives exist.',
        };
        attempts.push(record);
        logAttempt(record);
        lastFailureReason = record.failureReason ?? lastFailureReason;
        continue;
      }

      const record: AiAttemptRecord = {
        turnId: params.turnId,
        attempt,
        routingRequestId,
        provider: generated.provider,
        model: generated.model,
        upstreamRequestId: generated.upstreamRequestId,
        legality: 'valid',
        retryable: false,
        outcome: 'success',
        move,
      };
      attempts.push(record);
      logAttempt(record);

      return {
        outcome: 'success',
        move,
        provider: generated.provider,
        model: generated.model,
        attempts,
      };
    } catch (error) {
      const retryable = isRetryableFailure(error);
      const failureReason = safeFailureReason(error);
      const record: AiAttemptRecord = {
        turnId: params.turnId,
        attempt,
        routingRequestId,
        legality: 'provider_error',
        retryable,
        outcome: retryable && attempt < maxAttempts ? 'retry' : 'failed',
        failureReason,
      };
      attempts.push(record);
      logAttempt(record);
      lastFailureReason = failureReason;

      if (!retryable) {
        break;
      }
    }
  }

  return {
    outcome: 'failure',
    reason: lastFailureReason,
    attempts,
  };
}

function createAuthResponse(turnId: string, status: number, message: string) {
  return NextResponse.json({
    outcome: 'auth_required',
    turnId,
    message,
    attempts: [] as AiAttemptRecord[],
  }, {
    status,
    headers: noStoreHeaders,
  });
}

function createFailureResponse(turnId: string, status: number, message: string, attempts: AiAttemptRecord[]) {
  return NextResponse.json({
    outcome: 'failure',
    turnId,
    message,
    attempts,
  }, {
    status,
    headers: noStoreHeaders,
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  let fallbackTurnId = createAiTurnId();

  try {
    const principal = await authenticateStandalonePrincipal(request);
    if (principal.isAnonymous || principal.id !== process.env.KATIE_OWNER_AUTH_USER_ID) {
      return createAuthResponse(fallbackTurnId, 403, 'Owner authorization required for AI gameplay.');
    }
  } catch (error) {
    const status = error instanceof StandaloneAuthorizationError
      ? (typeof error.status === 'number' ? error.status : 401)
      : 401;
    return createAuthResponse(fallbackTurnId, status, 'Katie session required for AI gameplay.');
  }

  const body = await request.json().catch(() => null);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return createFailureResponse(fallbackTurnId, 400, 'Invalid AI move request payload.', []);
  }

  const turnId = parsed.data.turnId ?? fallbackTurnId;
  fallbackTurnId = turnId;

  const validationError = validateBoardAndMoves(parsed.data);
  if (validationError) {
    return createFailureResponse(turnId, 400, validationError, []);
  }

  const providers = getAvailableProviders();
  if (providers.length === 0) {
    return createFailureResponse(turnId, 503, 'No routed AI providers are currently configured.', []);
  }

  const board = parsed.data.board as Cell[];
  const legalMoves = parsed.data.legalMoves;

  const result = await runWithOrchestratorAccounting(() => resolveMoveWithRetries({
    turnId,
    board,
    legalMoves,
    executeAttempt: async ({ routingRequestId, board: currentBoard, legalMoves: currentLegalMoves }) => {
      const prompt = createMovePrompt(currentBoard, currentLegalMoves);
      const context = createRoutingContext(currentBoard, currentLegalMoves);

      const decision = await chooseProvider(prompt, context, providers, {
        routing_mode: 'best_answer',
        routingRequestId,
        decisionTimeoutMs: ROUTING_TIMEOUT_MS,
      });

      const response = await decision.provider.generate({
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        name: 'Milestone3TicTacToeOpponent',
        persona: 'You choose a legal tic-tac-toe move for O. Return strict JSON only.',
        summary: 'Respond only with JSON: {"move": <legal integer index>}.',
        user: prompt,
        history: [],
        modelId: decision.modelId,
        routingMode: 'best_answer',
        requestIntent: 'tic-tac-toe-o-turn',
      });

      assertProviderOutput(response as ProviderResponse);

      return {
        provider: response.provider,
        model: response.model,
        upstreamRequestId: response.providerResponseId ?? null,
        responseText: response.text,
      };
    },
  }));

  if (result.outcome === 'success') {
    return NextResponse.json({
      outcome: 'success',
      turnId,
      move: result.move,
      provider: result.provider,
      model: result.model,
      attempts: result.attempts,
    }, {
      headers: noStoreHeaders,
    });
  }

  return createFailureResponse(turnId, 502, result.reason, result.attempts);
}
