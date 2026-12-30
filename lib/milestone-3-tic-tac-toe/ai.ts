import type { Cell } from './engine';

export type AiAttemptLegality = 'valid' | 'malformed' | 'illegal' | 'provider_error';
export type AiAttemptOutcome = 'success' | 'retry' | 'failed';

export type AiAttemptRecord = {
  turnId: string;
  attempt: number;
  routingRequestId: string;
  provider?: string;
  model?: string;
  upstreamRequestId?: string | null;
  legality: AiAttemptLegality;
  retryable: boolean;
  outcome: AiAttemptOutcome;
  move?: number;
  failureReason?: string;
};

export type AiTurnSuccess = {
  outcome: 'success';
  turnId: string;
  move: number;
  provider?: string;
  model?: string;
  attempts: AiAttemptRecord[];
};

export type AiTurnAuthRequired = {
  outcome: 'auth_required';
  turnId: string;
  message: string;
  status: number;
  attempts: AiAttemptRecord[];
};

export type AiTurnFailure = {
  outcome: 'failure';
  turnId: string;
  message: string;
  status: number;
  attempts: AiAttemptRecord[];
};

export type AiTurnResult = AiTurnSuccess | AiTurnAuthRequired | AiTurnFailure;

type AiTurnPayload = {
  outcome?: unknown;
  turnId?: unknown;
  move?: unknown;
  provider?: unknown;
  model?: unknown;
  message?: unknown;
  error?: unknown;
  attempts?: unknown;
};

const VALID_CELL_VALUES = new Set<Cell>(['', 'X', 'O']);

function normalizeAttempts(value: unknown): AiAttemptRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const attempts: AiAttemptRecord[] = [];

  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const candidate = entry as Partial<AiAttemptRecord>;
    if (typeof candidate.turnId !== 'string' || typeof candidate.routingRequestId !== 'string') {
      continue;
    }
    if (typeof candidate.attempt !== 'number' || !Number.isInteger(candidate.attempt)) {
      continue;
    }
    if (candidate.legality !== 'valid' && candidate.legality !== 'malformed' && candidate.legality !== 'illegal' && candidate.legality !== 'provider_error') {
      continue;
    }
    if (candidate.outcome !== 'success' && candidate.outcome !== 'retry' && candidate.outcome !== 'failed') {
      continue;
    }

    attempts.push({
      turnId: candidate.turnId,
      attempt: candidate.attempt,
      routingRequestId: candidate.routingRequestId,
      provider: typeof candidate.provider === 'string' ? candidate.provider : undefined,
      model: typeof candidate.model === 'string' ? candidate.model : undefined,
      upstreamRequestId: typeof candidate.upstreamRequestId === 'string' || candidate.upstreamRequestId === null
        ? candidate.upstreamRequestId
        : undefined,
      legality: candidate.legality,
      retryable: candidate.retryable === true,
      outcome: candidate.outcome,
      move: typeof candidate.move === 'number' && Number.isInteger(candidate.move) ? candidate.move : undefined,
      failureReason: typeof candidate.failureReason === 'string' ? candidate.failureReason : undefined,
    });
  }

  return attempts;
}

export function listLegalMoves(board: Cell[]): number[] {
  if (!Array.isArray(board) || board.length !== 9 || board.some((cell) => !VALID_CELL_VALUES.has(cell))) {
    return [];
  }

  return board
    .map((cell, index) => ({ cell, index }))
    .filter((entry) => entry.cell === '')
    .map((entry) => entry.index);
}

export function createAiTurnId(): string {
  return `ttt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeMessage(payload: AiTurnPayload | null): string {
  if (typeof payload?.message === 'string' && payload.message.trim()) {
    return payload.message;
  }
  if (typeof payload?.error === 'string' && payload.error.trim()) {
    return payload.error;
  }
  return 'AI move request failed.';
}

export function parseAiTurnHttpResult(status: number, payload: unknown, fallbackTurnId: string): AiTurnResult {
  const parsed = payload && typeof payload === 'object' ? payload as AiTurnPayload : null;
  const turnId = typeof parsed?.turnId === 'string' && parsed.turnId.trim() ? parsed.turnId : fallbackTurnId;
  const attempts = normalizeAttempts(parsed?.attempts);

  if ((status === 401 || status === 403) || parsed?.outcome === 'auth_required') {
    return {
      outcome: 'auth_required',
      turnId,
      status,
      message: normalizeMessage(parsed),
      attempts,
    };
  }

  if (parsed?.outcome === 'success' && typeof parsed.move === 'number' && Number.isInteger(parsed.move)) {
    return {
      outcome: 'success',
      turnId,
      move: parsed.move,
      provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
      model: typeof parsed.model === 'string' ? parsed.model : undefined,
      attempts,
    };
  }

  return {
    outcome: 'failure',
    turnId,
    status,
    message: normalizeMessage(parsed),
    attempts,
  };
}

type RequestAiTurnInput = {
  board: Cell[];
  legalMoves: number[];
  turnId?: string;
  signal?: AbortSignal;
};

export async function requestRoutedAiMove(input: RequestAiTurnInput): Promise<AiTurnResult> {
  const turnId = input.turnId ?? createAiTurnId();
  const response = await fetch('/api/milestone-3-tic-tac-toe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    cache: 'no-store',
    signal: input.signal,
    body: JSON.stringify({
      board: input.board,
      legalMoves: input.legalMoves,
      turnId,
    }),
  });

  const payload = await response.json().catch(() => null);
  return parseAiTurnHttpResult(response.status, payload, turnId);
}
