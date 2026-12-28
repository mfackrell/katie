import type { Cell } from './engine';

export type AiTurnRequest = {
  board: Cell[];
  legalMoves: number[];
};

export type AiTurnResult =
  | { outcome: 'success'; move: number }
  | { outcome: 'auth_required'; reason: string }
  | { outcome: 'failure'; reason: string };

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeReason(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

export async function requestAiMove(payload: AiTurnRequest, signal?: AbortSignal): Promise<AiTurnResult> {
  let response: Response;
  try {
    response = await fetch('/api/milestone-3-tic-tac-toe', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal,
    });
  } catch {
    return { outcome: 'failure', reason: 'network_error' };
  }

  if (response.status === 401 || response.status === 403) {
    return { outcome: 'auth_required', reason: 'auth_required' };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return { outcome: 'failure', reason: 'invalid_response' };
  }

  const parsed = asObject(body);
  if (!parsed) {
    return { outcome: 'failure', reason: 'invalid_response' };
  }

  if (parsed.outcome === 'success' && Number.isInteger(parsed.move)) {
    return { outcome: 'success', move: parsed.move as number };
  }

  if (parsed.outcome === 'auth_required') {
    return {
      outcome: 'auth_required',
      reason: safeReason(parsed.reason, 'auth_required'),
    };
  }

  return {
    outcome: 'failure',
    reason: safeReason(parsed.reason, 'ai_failure'),
  };
}
