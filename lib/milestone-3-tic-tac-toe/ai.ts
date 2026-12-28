import { getAvailableProviders } from '@/lib/providers';
import type { LlmProvider, ProviderResponse } from '@/lib/providers/types';
import { chooseProvider } from '@/lib/router/master-router';
import { z } from 'zod';
import type { Cell } from './engine';

const aiMoveSchema = z.object({
  move: z.number().int().min(0).max(8),
});

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TIME_BUDGET_MS = 12_000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 4_000;

export type TicTacToeAiAttemptProvenance = {
  turnId: string;
  requestId: string;
  attempt: number;
  provider: LlmProvider['name'];
  model: string;
  upstreamResponseId: string | null;
  parseResult: 'valid' | 'empty' | 'malformed';
  legalMove: boolean;
  selectedMove: number | null;
  outcome: 'success' | 'retry' | 'failure';
  failureReason: string | null;
};

export type TicTacToeAiTurnSuccess = {
  outcome: 'success';
  move: number;
  turnId: string;
  attempts: number;
  provenance: TicTacToeAiAttemptProvenance[];
};

export type TicTacToeAiTurnFailure = {
  outcome: 'failure';
  turnId: string;
  attempts: number;
  reason:
    | 'no_providers'
    | 'routing_failure'
    | 'retry_exhausted'
    | 'time_exhausted'
    | 'provider_failure';
  message: string;
  provenance: TicTacToeAiAttemptProvenance[];
};

export type TicTacToeAiTurnResult = TicTacToeAiTurnSuccess | TicTacToeAiTurnFailure;

export type TicTacToeAiTurnRequest = {
  board: Cell[];
  legalMoves: number[];
  turnId: string;
  requestId?: string;
  maxAttempts?: number;
  timeBudgetMs?: number;
  attemptTimeoutMs?: number;
  signal?: AbortSignal;
};

type AiDependencies = {
  getProviders: () => LlmProvider[];
  selectProvider: typeof chooseProvider;
  now: () => number;
  randomUuid: () => string;
};

const defaultDependencies: AiDependencies = {
  getProviders: getAvailableProviders,
  selectProvider: chooseProvider,
  now: () => Date.now(),
  randomUuid: () => crypto.randomUUID(),
};

function parseStructuredMove(rawText: string): { status: 'valid'; move: number } | { status: 'empty' | 'malformed' } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { status: 'empty' };
  }

  const parseCandidate = (value: string): { status: 'valid'; move: number } | null => {
    try {
      const parsed = aiMoveSchema.parse(JSON.parse(value));
      return { status: 'valid', move: parsed.move };
    } catch {
      return null;
    }
  };

  const direct = parseCandidate(trimmed);
  if (direct) {
    return direct;
  }

  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]+?)\s*```$/i)?.[1];
  if (fenced) {
    const fencedParsed = parseCandidate(fenced);
    if (fencedParsed) {
      return fencedParsed;
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = parseCandidate(trimmed.slice(firstBrace, lastBrace + 1));
    if (sliced) {
      return sliced;
    }
  }

  return { status: 'malformed' };
}

function retryableProviderError(error: unknown): boolean {
  const value = error && typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const status = typeof value?.status === 'number' ? value.status : null;
  if (status !== null && RETRYABLE_STATUSES.has(status)) {
    return true;
  }

  const text = String((value?.message as string | undefined) ?? error ?? '').toLowerCase();
  return [
    'timed out',
    'timeout',
    'rate limit',
    'too many requests',
    'temporarily unavailable',
    'overloaded',
    'network',
    'econnreset',
    'eai_again',
    '503',
    '502',
    '500',
  ].some((needle) => text.includes(needle));
}

function movePrompt(input: TicTacToeAiTurnRequest): string {
  return [
    'You are playing Tic-Tac-Toe as O.',
    'Return JSON only with exactly one field: {"move": <legal_move_index>}.',
    'Do not include markdown or extra keys.',
    `Turn id: ${input.turnId}`,
    `Board cells [0..8]: ${JSON.stringify(input.board)}`,
    `Legal moves: ${JSON.stringify(input.legalMoves)}`,
  ].join('\n');
}

function createAttemptProvenance(
  base: Omit<TicTacToeAiAttemptProvenance, 'parseResult' | 'legalMove' | 'selectedMove' | 'outcome' | 'failureReason'>,
): TicTacToeAiAttemptProvenance {
  return {
    ...base,
    parseResult: 'malformed',
    legalMove: false,
    selectedMove: null,
    outcome: 'retry',
    failureReason: null,
  };
}

export async function playRoutedAiTurn(
  input: TicTacToeAiTurnRequest,
  deps: AiDependencies = defaultDependencies,
): Promise<TicTacToeAiTurnResult> {
  const requestId = input.requestId ?? deps.randomUuid();
  const startedAt = deps.now();
  const maxAttempts = Math.max(1, Math.min(8, input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
  const timeBudgetMs = Math.max(1_000, Math.min(20_000, input.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS));
  const attemptTimeoutMs = Math.max(300, Math.min(8_000, input.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS));
  const deadline = startedAt + timeBudgetMs;

  const providers = deps.getProviders();
  if (providers.length === 0) {
    return {
      outcome: 'failure',
      turnId: input.turnId,
      attempts: 0,
      reason: 'no_providers',
      message: 'No inference providers are currently available.',
      provenance: [],
    };
  }

  let selected;
  try {
    selected = await deps.selectProvider(
      'Select a legal tic-tac-toe move index for O.',
      'Return the strongest model for a short strict-JSON move-selection task.',
      providers,
      {
        requestIntent: 'general-text',
        routingRequestId: `${requestId}:routing`,
      },
    );
  } catch {
    return {
      outcome: 'failure',
      turnId: input.turnId,
      attempts: 0,
      reason: 'routing_failure',
      message: 'AI routing failed before a move could be generated.',
      provenance: [],
    };
  }

  const candidates = [{ provider: selected.provider, modelId: selected.modelId }, ...selected.fallbackChain]
    .filter((candidate, index, all) =>
      all.findIndex((value) => value.provider.name === candidate.provider.name && value.modelId === candidate.modelId) === index,
    );
  const provenance: TicTacToeAiAttemptProvenance[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const now = deps.now();
    if (now >= deadline) {
      return {
        outcome: 'failure',
        turnId: input.turnId,
        attempts: provenance.length,
        reason: 'time_exhausted',
        message: 'AI move generation timed out before a valid move was returned.',
        provenance,
      };
    }

    const candidate = candidates[(attempt - 1) % candidates.length];
    const remainingMs = Math.max(1, deadline - now);
    const timeoutSignal = AbortSignal.timeout(Math.min(attemptTimeoutMs, remainingMs));
    const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
    const attemptProvenance = createAttemptProvenance({
      turnId: input.turnId,
      requestId,
      attempt,
      provider: candidate.provider.name,
      model: candidate.modelId,
      upstreamResponseId: null,
    });

    try {
      const response: ProviderResponse = await candidate.provider.generate({
        name: 'Katie',
        persona:
          'You are a tic-tac-toe move engine. Return JSON only. Output exactly: {"move": <number>} and nothing else.',
        summary: 'Choose one legal move for O based on the provided board and legal move list.',
        user: movePrompt(input),
        history: [],
        modelId: candidate.modelId,
        requestIntent: 'general-text',
        signal,
      });

      attemptProvenance.upstreamResponseId = response.providerResponseId ?? null;

      const parsed = parseStructuredMove(response.text ?? '');
      if (parsed.status !== 'valid') {
        attemptProvenance.parseResult = parsed.status;
        attemptProvenance.outcome = attempt === maxAttempts ? 'failure' : 'retry';
        attemptProvenance.failureReason = `structured_${parsed.status}`;
        provenance.push(attemptProvenance);
        console.info('[Milestone3TttAiAttempt]', attemptProvenance);
        continue;
      }

      const legalMove = input.legalMoves.includes(parsed.move);
      attemptProvenance.parseResult = 'valid';
      attemptProvenance.legalMove = legalMove;
      attemptProvenance.selectedMove = parsed.move;

      if (!legalMove) {
        attemptProvenance.outcome = attempt === maxAttempts ? 'failure' : 'retry';
        attemptProvenance.failureReason = 'illegal_move';
        provenance.push(attemptProvenance);
        console.info('[Milestone3TttAiAttempt]', attemptProvenance);
        continue;
      }

      attemptProvenance.outcome = 'success';
      provenance.push(attemptProvenance);
      console.info('[Milestone3TttAiAttempt]', attemptProvenance);
      return {
        outcome: 'success',
        move: parsed.move,
        turnId: input.turnId,
        attempts: provenance.length,
        provenance,
      };
    } catch (error) {
      const retryable = retryableProviderError(error);
      attemptProvenance.parseResult = 'empty';
      attemptProvenance.outcome = retryable && attempt < maxAttempts ? 'retry' : 'failure';
      attemptProvenance.failureReason = retryable ? 'retryable_provider_failure' : 'provider_failure';
      provenance.push(attemptProvenance);
      console.info('[Milestone3TttAiAttempt]', attemptProvenance);

      if (!retryable) {
        return {
          outcome: 'failure',
          turnId: input.turnId,
          attempts: provenance.length,
          reason: 'provider_failure',
          message: 'The selected provider failed and cannot be retried safely.',
          provenance,
        };
      }
    }
  }

  return {
    outcome: 'failure',
    turnId: input.turnId,
    attempts: provenance.length,
    reason: 'retry_exhausted',
    message: 'AI retries were exhausted before a legal move was returned.',
    provenance,
  };
}
