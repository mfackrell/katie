import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AI_MODEL,
  requestAiMove,
} from '../../lib/milestone-4-checkers/ai';
import {
  createInitialState,
  transition,
  type GameAction,
  type GameState,
} from '../../lib/milestone-4-checkers/engine';

type ModelStep = {
  action: GameAction;
  expectedState: GameState;
};

const modelInitialState: GameState = {
  draw: { rep: 1, idle: 0 },
  rows: ['.b.b.b.b', 'b.b.b.b.', '.b.b.b.b', '........', '........', 'r.r.r.r.', '.r.r.r.r', 'r.r.r.r.'],
  turn: 'r',
  forced: null,
  result: 'in_progress',
  status: 'Red to move',
  winner: '',
};

const modelScenarios: ReadonlyArray<{ id: string; steps: ReadonlyArray<ModelStep> }> = [
  {
    id: 'm-init-invalid',
    steps: [
      {
        action: { type: 'move', from: [5, 0], to: [4, 1] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['.b.b.b.b', 'b.b.b.b.', '.b.b.b.b', '........', '.r......', '..r.r.r.', '.r.r.r.r', 'r.r.r.r.'],
          turn: 'b',
          forced: null,
          result: 'in_progress',
          status: 'Black to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [5, 2], to: [4, 3] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['.b.b.b.b', 'b.b.b.b.', '.b.b.b.b', '........', '.r......', '..r.r.r.', '.r.r.r.r', 'r.r.r.r.'],
          turn: 'b',
          forced: null,
          result: 'in_progress',
          status: 'Black to move',
          winner: '',
        },
      },
    ],
  },
  {
    id: 'm-mandatory-chain',
    steps: [
      {
        action: {
          type: 'load',
          state: {
            draw: { rep: 1, idle: 0 },
            rows: ['........', '........', '...b....', '........', '.b......', 'r...r...', '........', '........'],
            turn: 'r',
            forced: null,
            result: 'in_progress',
            status: 'Red to move',
            winner: '',
          },
        },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '........', '...b....', '........', '.b......', 'r...r...', '........', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [5, 4], to: [4, 5] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '........', '...b....', '........', '.b......', 'r...r...', '........', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [5, 0], to: [3, 2] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '........', '...b....', '..r.....', '........', '....r...', '........', '........'],
          turn: 'r',
          forced: [3, 2],
          result: 'in_progress',
          status: 'Red must continue jump',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [5, 4], to: [4, 5] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '........', '...b....', '..r.....', '........', '....r...', '........', '........'],
          turn: 'r',
          forced: [3, 2],
          result: 'in_progress',
          status: 'Red must continue jump',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [3, 2], to: [1, 4] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '....r...', '........', '........', '........', '....r...', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'win',
          status: 'Red wins',
          winner: 'r',
        },
      },
    ],
  },
  {
    id: 'm-crown-king',
    steps: [
      {
        action: {
          type: 'load',
          state: {
            draw: { rep: 1, idle: 0 },
            rows: ['........', '..b.....', '.r......', '........', '........', '......b.', '........', '........'],
            turn: 'r',
            forced: null,
            result: 'in_progress',
            status: 'Red to move',
            winner: '',
          },
        },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '..b.....', '.r......', '........', '........', '......b.', '........', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [2, 1], to: [0, 3] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['...R....', '........', '........', '........', '........', '......b.', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'in_progress',
          status: 'Black to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [5, 6], to: [6, 5] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['...R....', '........', '........', '........', '........', '........', '.....b..', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [0, 3], to: [1, 2] },
        expectedState: {
          draw: { rep: 1, idle: 1 },
          rows: ['........', '..R.....', '........', '........', '........', '........', '.....b..', '........'],
          turn: 'b',
          forced: null,
          result: 'in_progress',
          status: 'Black to move',
          winner: '',
        },
      },
    ],
  },
  {
    id: 'm-terminal-reset',
    steps: [
      {
        action: {
          type: 'load',
          state: {
            draw: { rep: 1, idle: 0 },
            rows: ['........', '........', '.b......', '..R.....', '........', '........', '........', '........'],
            turn: 'r',
            forced: null,
            result: 'in_progress',
            status: 'Red to move',
            winner: '',
          },
        },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', '........', '.b......', '..R.....', '........', '........', '........', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [3, 2], to: [1, 0] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', 'R.......', '........', '........', '........', '........', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'win',
          status: 'Red wins',
          winner: 'r',
        },
      },
      {
        action: { type: 'move', from: [1, 0], to: [2, 1] },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['........', 'R.......', '........', '........', '........', '........', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'win',
          status: 'Red wins',
          winner: 'r',
        },
      },
      {
        action: { type: 'reset' },
        expectedState: {
          draw: { rep: 1, idle: 0 },
          rows: ['.b.b.b.b', 'b.b.b.b.', '.b.b.b.b', '........', '........', 'r.r.r.r.', '.r.r.r.r', 'r.r.r.r.'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
    ],
  },
  {
    id: 'm-auto-draw',
    steps: [
      {
        action: {
          type: 'load',
          state: {
            draw: { rep: 1, idle: 79 },
            rows: ['.......B', '........', '........', '..R.....', '........', '........', '........', '........'],
            turn: 'r',
            forced: null,
            result: 'in_progress',
            status: 'Red to move',
            winner: '',
          },
        },
        expectedState: {
          draw: { rep: 1, idle: 79 },
          rows: ['.......B', '........', '........', '..R.....', '........', '........', '........', '........'],
          turn: 'r',
          forced: null,
          result: 'in_progress',
          status: 'Red to move',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [3, 2], to: [2, 1] },
        expectedState: {
          draw: { rep: 1, idle: 80 },
          rows: ['.......B', '........', '.R......', '........', '........', '........', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'draw',
          status: 'Draw',
          winner: '',
        },
      },
      {
        action: { type: 'move', from: [2, 1], to: [1, 0] },
        expectedState: {
          draw: { rep: 1, idle: 80 },
          rows: ['.......B', '........', '.R......', '........', '........', '........', '........', '........'],
          turn: 'b',
          forced: null,
          result: 'draw',
          status: 'Draw',
          winner: '',
        },
      },
    ],
  },
];

describe('milestone 4 checkers engine', () => {
  it('matches all registered model scenarios exactly and preserves prior state immutability', () => {
    for (const scenario of modelScenarios) {
      let state = structuredClone(modelInitialState);

      for (const [index, step] of scenario.steps.entries()) {
        const priorSnapshot = structuredClone(state);
        const actionSnapshot = structuredClone(step.action);
        const next = transition(state, actionSnapshot);

        expect(next).toEqual(step.expectedState);
        expect(state).toEqual(priorSnapshot);
        expect(actionSnapshot).toEqual(step.action);

        state = next;
      }
    }
  });

  it('enforces automatic threefold repetition draw', () => {
    let state = transition(createInitialState(), {
      type: 'load',
      state: {
        draw: { rep: 1, idle: 0 },
        rows: ['.......B', '........', '........', '..R.....', '........', '........', '........', '........'],
        turn: 'r',
        forced: null,
        result: 'in_progress',
        status: 'Red to move',
        winner: '',
      },
    });

    const cycle: ReadonlyArray<GameAction> = [
      { type: 'move', from: [3, 2], to: [2, 1] },
      { type: 'move', from: [0, 7], to: [1, 6] },
      { type: 'move', from: [2, 1], to: [3, 2] },
      { type: 'move', from: [1, 6], to: [0, 7] },
      { type: 'move', from: [3, 2], to: [2, 1] },
      { type: 'move', from: [0, 7], to: [1, 6] },
      { type: 'move', from: [2, 1], to: [3, 2] },
      { type: 'move', from: [1, 6], to: [0, 7] },
    ];

    for (const action of cycle) {
      state = transition(state, action);
    }

    expect(state.result).toBe('draw');
    expect(state.status).toBe('Draw');
    expect(state.winner).toBe('');
    expect(state.turn).toBe('r');
    expect(state.rows).toEqual(['.......B', '........', '........', '..R.....', '........', '........', '........', '........']);
  });
});

describe('milestone 4 checkers AI client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps middleware session/auth gating responses to auth_required', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => {
        return new Response(JSON.stringify({ error: 'Session verification unavailable.' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      },
    );

    vi.stubGlobal('fetch', fetchMock);

    const result = await requestAiMove({
      state: createInitialState(),
      legalMoves: [],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      outcome: 'auth_required',
      reason: 'Session verification unavailable.',
    });
  });

  it('sends default model when caller omits model', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => {
        return new Response(JSON.stringify({ outcome: 'success', move: { from: [5, 2], to: [4, 3] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    );

    vi.stubGlobal('fetch', fetchMock);

    const state = createInitialState();
    const result = await requestAiMove({
      state,
      legalMoves: [{ from: [5, 2], to: [4, 3] }],
    });

    expect(result).toEqual({
      outcome: 'success',
      move: { from: [5, 2], to: [4, 3] },
    });

    const requestBody = fetchMock.mock.calls.at(0)?.[1]?.body;
    expect(typeof requestBody).toBe('string');
    if (typeof requestBody !== 'string') {
      throw new Error('Expected JSON request body');
    }

    const payload = JSON.parse(requestBody) as { model: string };
    expect(payload.model).toBe(DEFAULT_AI_MODEL);
  });
});
