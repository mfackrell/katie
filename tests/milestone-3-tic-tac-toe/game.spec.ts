import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_MODEL, requestAiMove } from '../../lib/milestone-3-tic-tac-toe/ai';
import {
  createInitialState,
  legalMoves,
  transition,
  type GameState,
} from '../../lib/milestone-3-tic-tac-toe/engine';

const initialTwoPlayerState: GameState = createInitialState();

describe('milestone 3 tic-tac-toe engine', () => {
  it('plays legal moves, ignores occupied cells, and locks after win', () => {
    let state = structuredClone(initialTwoPlayerState);

    state = transition(state, { type: 'play', index: 0 });
    expect(state.board[0]).toBe('X');
    expect(state.status).toBe("O's turn");

    const afterIllegal = transition(state, { type: 'play', index: 0 });
    expect(afterIllegal).toEqual(state);

    state = transition(state, { type: 'play', index: 1 });
    state = transition(state, { type: 'play', index: 3 });
    state = transition(state, { type: 'play', index: 2 });
    state = transition(state, { type: 'play', index: 6 });

    expect(state.result).toBe('win');
    expect(state.winner).toBe('X');
    expect(state.status).toBe('X wins');

    const locked = transition(state, { type: 'play', index: 4 });
    expect(locked).toEqual(state);
  });

  it('detects draw', () => {
    let state = structuredClone(initialTwoPlayerState);

    const sequence = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    for (const index of sequence) {
      state = transition(state, { type: 'play', index });
    }

    expect(state.result).toBe('draw');
    expect(state.status).toBe('Draw');
    expect(state.winner).toBe('');
  });

  it('supports mode transitions and reset behavior without changing turn rules', () => {
    let state = transition(structuredClone(initialTwoPlayerState), {
      type: 'setMode',
      mode: 'vs_ai',
    });

    expect(state.mode).toBe('vs_ai');
    expect(state.status).toBe("X's turn");

    state = transition(state, { type: 'play', index: 0 });
    expect(state.board[0]).toBe('X');
    expect(state.currentPlayer).toBe('O');
    expect(state.status).toBe("O's turn");

    const pending = transition(state, { type: 'aiPlayPending' });
    expect(pending).toEqual(state);

    state = transition(state, { type: 'play', index: 4 });
    expect(state.board[4]).toBe('O');
    expect(state.currentPlayer).toBe('X');
    expect(state.status).toBe("X's turn");

    const reset = transition(state, { type: 'reset' });
    expect(reset).toEqual({ ...createInitialState(), mode: 'vs_ai' });
  });

  it('returns legal move indexes from the current board', () => {
    let state = structuredClone(initialTwoPlayerState);

    expect(legalMoves(state.board)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

    state = transition(state, { type: 'play', index: 0 });
    state = transition(state, { type: 'play', index: 4 });
    state = transition(state, { type: 'play', index: 8 });

    expect(legalMoves(state.board)).toEqual([1, 2, 3, 5, 6, 7]);
  });
});

describe('milestone 3 tic-tac-toe AI client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps middleware session/auth gating errors to auth_required', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'Session verification unavailable.' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await requestAiMove({
      board: createInitialState().board,
      legalMoves: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      outcome: 'auth_required',
      reason: 'Session verification unavailable.',
    });
  });

  it('keeps non-auth 503 payloads as AI failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify({ error: 'Provider gateway timeout' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const result = await requestAiMove({
      board: createInitialState().board,
      legalMoves: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    });

    expect(result).toEqual({ outcome: 'failure', reason: 'ai_failure' });
  });

  it('sends the default model when caller omits model', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => {
        return new Response(JSON.stringify({ outcome: 'success', move: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const requestPayload = {
      board: createInitialState().board,
      legalMoves: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    };
    const result = await requestAiMove(requestPayload);

    expect(result).toEqual({ outcome: 'success', move: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const call = fetchMock.mock.calls.at(0);
    expect(call).toBeDefined();
    if (!call) {
      throw new Error('Expected fetch to have one call');
    }
    const requestBody = call[1]?.body;
    expect(typeof requestBody).toBe('string');
    if (typeof requestBody !== 'string') {
      throw new Error('Expected request body to be a JSON string');
    }
    const payload = JSON.parse(requestBody) as {
      board: string[];
      legalMoves: number[];
      model: string;
    };

    expect(payload.board).toEqual(requestPayload.board);
    expect(payload.legalMoves).toEqual(requestPayload.legalMoves);
    expect(payload.model).toBe(DEFAULT_AI_MODEL);
  });

  it('passes explicit model selection through unchanged', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => {
        return new Response(JSON.stringify({ outcome: 'success', move: 3 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    await requestAiMove({
      board: createInitialState().board,
      legalMoves: [0, 1, 2, 3, 4, 5, 6, 7, 8],
      model: 'openai/gpt-6.2-sol',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls.at(0);
    expect(call).toBeDefined();
    if (!call) {
      throw new Error('Expected fetch to have one call');
    }
    const requestBody = call[1]?.body;
    expect(typeof requestBody).toBe('string');
    if (typeof requestBody !== 'string') {
      throw new Error('Expected request body to be a JSON string');
    }
    const payload = JSON.parse(requestBody) as { model: string };
    expect(payload.model).toBe('openai/gpt-6.2-sol');
  });
});
