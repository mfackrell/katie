import { NextRequest, NextResponse } from 'next/server';
import {
  AI_MODEL_OPTIONS,
  DEFAULT_AI_MODEL,
} from '../../../lib/milestone-4-checkers/ai';
import {
  type GameState,
  type Move,
  legalMoves as computeLegalMoves,
  isValidState,
} from '../../../lib/milestone-4-checkers/engine';
import { getAvailableProviders } from '../../../lib/providers';
import { ProviderResponseError, assertProviderOutput } from '../../../lib/providers/response-errors';
import type { LlmProvider, ProviderResponse } from '../../../lib/providers/types';
import { chooseProvider } from '../../../lib/router/master-router';
import {
  SessionVerificationUnavailable,
  StandaloneAuthorizationError,
  authenticateStandalonePrincipal,
} from '../../../lib/standalone-accounting/auth';
import { runWithOrchestratorAccounting } from '../../../lib/standalone-accounting/context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

const noStore = { 'Cache-Control': 'no-store, private' };
const MAX_ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 20_000;
const TURN_TIMEOUT_MS = 45_000;

type TurnRequest = {
  state: GameState;
  legalMoves: Move[];
  model: string;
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
  move: Move | null;
  retryable: boolean;
  reason: string;
};

type OfferedModel = (typeof AI_MODEL_OPTIONS)[number];

type ResolvedModelSelection = {
  option: OfferedModel;
  provider: LlmProvider;
  modelId: string;
};

const modelOptionsByValue = new Map<string, OfferedModel>(
  AI_MODEL_OPTIONS.map((option) => [option.value, option]),
);

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/^models\//, '');
}

function isPosition(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 0 &&
    value[0] < 8 &&
    value[1] >= 0 &&
    value[1] < 8
  );
}

function isMove(value: unknown): value is Move {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const move = value as Record<string, unknown>;
  return isPosition(move.from) && isPosition(move.to);
}

function normalizeMove(move: Move): Move {
  return {
    from: [move.from[0], move.from[1]],
    to: [move.to[0], move.to[1]],
  };
}

function moveKey(move: Move): string {
  return `${move.from[0]},${move.from[1]}->${move.to[0]},${move.to[1]}`;
}

function sortedMoves(moves: ReadonlyArray<Move>): Move[] {
  return [...moves].map(normalizeMove).sort((left, right) => moveKey(left).localeCompare(moveKey(right)));
}

function equalMoveSets(left: ReadonlyArray<Move>, right: ReadonlyArray<Move>): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const leftSorted = sortedMoves(left);
  const rightSorted = sortedMoves(right);
  return leftSorted.every((move, index) => moveKey(move) === moveKey(rightSorted[index]));
}

function parseRequestBody(value: unknown): { ok: true; payload: TurnRequest } | { ok: false; reason: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const payload = value as Record<string, unknown>;
  const stateRaw = payload.state;
  const legalMovesRaw = payload.legalMoves;
  const modelRaw = payload.model;

  if (!isValidState(stateRaw)) {
    return { ok: false, reason: 'invalid_state' };
  }

  if (stateRaw.result !== 'in_progress') {
    return { ok: false, reason: 'state_not_in_progress' };
  }

  if (stateRaw.turn !== 'b') {
    return { ok: false, reason: 'board_not_black_turn' };
  }

  if (!Array.isArray(legalMovesRaw)) {
    return { ok: false, reason: 'invalid_legal_moves' };
  }

  const legalMoveSet = new Set<string>();
  const legalMoves: Move[] = [];

  for (const value of legalMovesRaw) {
    if (!isMove(value)) {
      return { ok: false, reason: 'invalid_legal_moves' };
    }

    const move = normalizeMove(value);
    const key = moveKey(move);
    if (legalMoveSet.has(key)) {
      return { ok: false, reason: 'duplicate_legal_moves' };
    }

    legalMoveSet.add(key);
    legalMoves.push(move);
  }

  if (modelRaw !== undefined && (typeof modelRaw !== 'string' || modelRaw.trim().length === 0)) {
    return { ok: false, reason: 'invalid_model' };
  }

  const state = structuredClone(stateRaw);
  const boardLegalMoves = computeLegalMoves(state);

  if (!equalMoveSets(legalMoves, boardLegalMoves)) {
    return { ok: false, reason: 'legal_moves_mismatch' };
  }

  if (boardLegalMoves.length === 0) {
    return { ok: false, reason: 'no_legal_moves' };
  }

  return {
    ok: true,
    payload: {
      state,
      legalMoves: sortedMoves(legalMoves),
      model: (modelRaw as string | undefined)?.trim() ?? DEFAULT_AI_MODEL,
    },
  };
}

function removeCodeFence(text: string): string {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : text.trim();
}

function parseStructuredMove(text: string): { ok: true; move: Move } | { ok: false; reason: string } {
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
      if (!isMove(parsed)) {
        continue;
      }

      return { ok: true, move: normalizeMove(parsed) };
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
    const code = String(error.code ?? 'unknown').toLowerCase();
    return `provider_${code}`;
  }

  if (error instanceof Error && error.name === 'AbortError') {
    return 'attempt_timeout';
  }

  return 'provider_request_failed';
}

function aiPrompt(
  state: GameState,
  legalMoves: ReadonlyArray<Move>,
  previousRejection: string | null,
): string {
  return [
    'You are playing American checkers as Black (b/B).',
    'Board has 8 rows. Characters: . empty, r red man, R red king, b black man, B black king.',
    `Current rows: ${JSON.stringify(state.rows)}`,
    `Turn: ${state.turn}`,
    `Forced piece: ${JSON.stringify(state.forced)}`,
    `Legal moves for Black: ${JSON.stringify(legalMoves)}`,
    previousRejection
      ? `The previous answer was rejected for this reason: ${previousRejection}.`
      : 'No previous answer has been rejected.',
    'Return strict JSON only with keys: {"from":[row,col],"to":[row,col]}.',
    'No markdown, no explanation, no additional keys.',
  ].join('\n');
}

function outcomeFailure(turnId: string, reason: string, attempts: AttemptEvidence[], status = 200): NextResponse {
  console.warn('[Checkers AI] turn_failed', { turnId, reason, attempts });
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

function resolveAvailableModelId(availableModels: ReadonlyArray<string>, requestedModelId: string): string | null {
  const normalizedRequested = normalizeModelId(requestedModelId);
  const exact = availableModels.find((model) => normalizeModelId(model) === normalizedRequested);
  if (exact) {
    return exact;
  }

  return (
    availableModels.find(
      (model) => normalizeModelId(model).startsWith(`${normalizedRequested}-`),
    ) ?? null
  );
}

async function resolveModelSelection(
  requestedModel: string,
  providers: ReadonlyArray<LlmProvider>,
): Promise<{ ok: true; selection: ResolvedModelSelection } | { ok: false; reason: string; status: number }> {
  const option = modelOptionsByValue.get(requestedModel);
  if (!option) {
    return { ok: false, reason: 'model_not_offered', status: 400 };
  }

  const provider = providers.find((candidate) => candidate.name === option.provider);
  if (!provider) {
    return { ok: false, reason: 'selected_provider_unavailable', status: 503 };
  }

  let availableModels: string[];
  try {
    availableModels = await provider.listModels();
  } catch {
    return { ok: false, reason: 'selected_model_unavailable', status: 503 };
  }

  const modelId = resolveAvailableModelId(availableModels, option.modelId);
  if (!modelId) {
    return { ok: false, reason: 'selected_model_unavailable', status: 503 };
  }

  return {
    ok: true,
    selection: {
      option,
      provider,
      modelId,
    },
  };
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

  const selectedModel = await resolveModelSelection(parsedBody.payload.model, providers);
  if (!selectedModel.ok) {
    return NextResponse.json(
      { outcome: 'failure', reason: selectedModel.reason },
      { status: selectedModel.status, headers: noStore },
    );
  }

  const turnId = crypto.randomUUID();
  const attempts: AttemptEvidence[] = [];
  const deadlineAt = Date.now() + TURN_TIMEOUT_MS;
  let previousRejection: string | null = null;
  const routingContext = [
    'Game move selection request for the browser checkers opponent.',
    `Turn id: ${turnId}`,
    `Rows: ${JSON.stringify(parsedBody.payload.state.rows)}`,
    `Turn: ${parsedBody.payload.state.turn}`,
    `Forced: ${JSON.stringify(parsedBody.payload.state.forced)}`,
    `Legal moves: ${JSON.stringify(parsedBody.payload.legalMoves)}`,
    `Selected model option: ${selectedModel.selection.option.value}`,
    `Selected concrete model id: ${selectedModel.selection.provider.name}/${selectedModel.selection.modelId}`,
  ].join('\n');
  const legalMoveKeys = new Set(parsedBody.payload.legalMoves.map(moveKey));

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (Date.now() >= deadlineAt) {
      return outcomeFailure(turnId, 'retry_exhausted', attempts);
    }

    const routingRequestId = `${turnId}:attempt-${attempt}`;
    const attemptRecord: AttemptEvidence = {
      turnId,
      attempt,
      routingRequestId,
      provider: selectedModel.selection.provider.name,
      model: selectedModel.selection.modelId,
      upstreamRequestId: null,
      legality: 'routing_failure',
      move: null,
      retryable: false,
      reason: 'unknown',
    };

    const prompt = aiPrompt(parsedBody.payload.state, parsedBody.payload.legalMoves, previousRejection);

    try {
      const routingDecision = await runWithOrchestratorAccounting(() =>
        chooseProvider(prompt, routingContext, [selectedModel.selection.provider], {
          routingRequestId,
          requiredProvider: selectedModel.selection.provider.name,
          candidateAllowed: (providerName, modelId) =>
            providerName === selectedModel.selection.provider.name &&
            normalizeModelId(modelId) === normalizeModelId(selectedModel.selection.modelId),
        }),
      );

      attemptRecord.provider = routingDecision.provider.name;
      attemptRecord.model = routingDecision.modelId;

      if (
        routingDecision.provider.name !== selectedModel.selection.provider.name ||
        normalizeModelId(routingDecision.modelId) !== normalizeModelId(selectedModel.selection.modelId)
      ) {
        attemptRecord.legality = 'routing_failure';
        attemptRecord.retryable = false;
        attemptRecord.reason = 'selected_model_not_honored';
        attempts.push(attemptRecord);
        return outcomeFailure(turnId, 'provider_error', attempts);
      }

      const remainingMs = Math.max(1, deadlineAt - Date.now());
      const timeoutMs = Math.min(ATTEMPT_TIMEOUT_MS, remainingMs);
      const attemptTimeout = AbortSignal.timeout(timeoutMs);
      const signal = request.signal
        ? AbortSignal.any([request.signal, attemptTimeout])
        : attemptTimeout;

      const providerResult = await runWithOrchestratorAccounting(() =>
        routingDecision.provider.generate({
          name: 'checkers-opponent',
          persona: 'Return strict JSON only with one legal move object.',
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
        previousRejection =
          'malformed response; return exactly one JSON object with {"from":[row,col],"to":[row,col]}';
        console.info('[Checkers AI] attempt', attemptRecord);
        if (attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
          continue;
        }
        return outcomeFailure(turnId, 'retry_exhausted', attempts);
      }

      const move = moveParsing.move;
      if (!legalMoveKeys.has(moveKey(move))) {
        attemptRecord.legality = 'illegal';
        attemptRecord.retryable = true;
        attemptRecord.reason = 'move_not_legal';
        attemptRecord.move = move;
        attempts.push(attemptRecord);
        previousRejection =
          `move ${JSON.stringify(move)} is illegal; legal moves are ${JSON.stringify(parsedBody.payload.legalMoves)}`;
        console.info('[Checkers AI] attempt', attemptRecord);
        if (attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
          continue;
        }
        return outcomeFailure(turnId, 'retry_exhausted', attempts);
      }

      attemptRecord.legality = 'valid';
      attemptRecord.retryable = false;
      attemptRecord.reason = 'ok';
      attemptRecord.move = move;
      attempts.push(attemptRecord);

      const provenance = {
        turnId,
        provider: routingDecision.provider.name,
        model: routingDecision.modelId,
        upstreamRequestId: providerResult.providerResponseId ?? null,
      };

      console.info('[Checkers AI] turn_success', {
        turnId,
        move,
        attempts,
        provenance,
      });

      return NextResponse.json(
        {
          outcome: 'success',
          move,
          turnId,
          provider: routingDecision.provider.name,
          model: routingDecision.modelId,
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
      console.warn('[Checkers AI] attempt_error', attemptRecord);

      if (retryable && attempt < MAX_ATTEMPTS && Date.now() < deadlineAt) {
        continue;
      }

      return outcomeFailure(turnId, retryable ? 'retry_exhausted' : 'provider_error', attempts);
    }
  }

  return outcomeFailure(turnId, 'retry_exhausted', attempts);
}

export type CheckersAiAttemptEvidence = AttemptEvidence;
export type CheckersAiProviderResult = ProviderResponse;
