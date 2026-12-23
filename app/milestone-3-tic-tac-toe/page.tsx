'use client';

import { useEffect, useRef, useState } from 'react';
import './styles.css';
import {
  createInitialState,
  legalMoves,
  type GameAction,
  type GameState,
  transition,
} from '@/lib/milestone-3-tic-tac-toe/engine';

type GameMode = 'two-player' | 'vs-ai';

type AiTurnStatus =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'auth-required'; message: string }
  | { kind: 'failure'; message: string };

type AiTurnApiResponse =
  | {
      outcome: 'success';
      move: number;
      turnId: string;
      attempts: number;
    }
  | {
      outcome: 'failure';
      reason: string;
      message?: string;
      turnId?: string;
      attempts?: number;
    }
  | {
      outcome: 'auth_required';
      reason: string;
      message?: string;
    };

const AI_ENDPOINT = '/api/milestone-3-tic-tac-toe';

function statusText(state: GameState): string {
  return state.status;
}

function applyAction(state: GameState, action: GameAction): GameState {
  return transition(state, action);
}

export default function Milestone3TicTacToePage() {
  const [mode, setMode] = useState<GameMode>('two-player');
  const [state, setState] = useState<GameState>(createInitialState);
  const [aiStatus, setAiStatus] = useState<AiTurnStatus>({ kind: 'idle' });
  const pendingAiAbortRef = useRef<AbortController | null>(null);
  const attemptedTurnRef = useRef<string | null>(null);

  const clearPendingAi = () => {
    if (pendingAiAbortRef.current) {
      pendingAiAbortRef.current.abort();
      pendingAiAbortRef.current = null;
    }
  };

  const resetGame = () => {
    clearPendingAi();
    attemptedTurnRef.current = null;
    setAiStatus({ kind: 'idle' });
    setState(createInitialState());
  };

  const switchMode = (nextMode: GameMode) => {
    clearPendingAi();
    attemptedTurnRef.current = null;
    setAiStatus({ kind: 'idle' });
    setMode(nextMode);
    setState(createInitialState());
  };

  const handleCellClick = (index: number) => {
    setState((current) => {
      if (current.result !== 'in_progress') {
        return current;
      }

      if (mode === 'vs-ai' && current.currentPlayer === 'O') {
        return current;
      }

      const next = applyAction(current, { type: 'play', index });
      if (next !== current) {
        setAiStatus({ kind: 'idle' });
      }
      return next;
    });
  };

  useEffect(() => {
    clearPendingAi();

    if (mode !== 'vs-ai') {
      return;
    }

    if (state.currentPlayer !== 'O' || state.result !== 'in_progress') {
      return;
    }

    const moves = legalMoves(state.board);
    if (moves.length < 1) {
      return;
    }

    const turnKey = `${state.board.join('')}:${moves.join(',')}`;
    if (attemptedTurnRef.current === turnKey) {
      return;
    }
    attemptedTurnRef.current = turnKey;
    setAiStatus({ kind: 'pending' });

    const controller = new AbortController();
    pendingAiAbortRef.current = controller;

    const makeMove = async () => {
      const turnId = `ttt-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const response = await fetch(AI_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          board: state.board,
          legalMoves: moves,
          turnId,
        }),
        signal: controller.signal,
        cache: 'no-store',
      });

      const payload = (await response.json().catch(() => null)) as AiTurnApiResponse | { error?: string } | null;

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          const message =
            (payload && 'message' in payload && typeof payload.message === 'string' && payload.message) ||
            'Sign in is required to play against the AI opponent.';
          setAiStatus({ kind: 'auth-required', message });
          return;
        }

        const message =
          (payload && 'message' in payload && typeof payload.message === 'string' && payload.message) ||
          (payload && 'error' in payload && typeof payload.error === 'string' && payload.error) ||
          'AI move failed. Start a new game to try again.';
        setAiStatus({ kind: 'failure', message });
        return;
      }

      if (!payload || !('outcome' in payload)) {
        setAiStatus({ kind: 'failure', message: 'AI returned an invalid response.' });
        return;
      }

      if (payload.outcome === 'auth_required') {
        setAiStatus({
          kind: 'auth-required',
          message: payload.message ?? 'Sign in is required to play against the AI opponent.',
        });
        return;
      }

      if (payload.outcome === 'failure') {
        setAiStatus({
          kind: 'failure',
          message: payload.message ?? 'AI move failed. Start a new game to try again.',
        });
        return;
      }

      const selectedMove = payload.move;
      if (!Number.isInteger(selectedMove) || !moves.includes(selectedMove)) {
        setAiStatus({ kind: 'failure', message: 'AI returned an illegal move.' });
        return;
      }

      let applied = false;
      setState((current) => {
        if (current.currentPlayer !== 'O' || current.result !== 'in_progress') {
          return current;
        }

        const currentLegalMoves = legalMoves(current.board);
        if (!currentLegalMoves.includes(selectedMove)) {
          return current;
        }

        applied = true;
        return applyAction(current, { type: 'play', index: selectedMove });
      });

      if (applied) {
        setAiStatus({ kind: 'idle' });
      } else {
        setAiStatus({ kind: 'failure', message: 'AI move could not be applied to the current board.' });
      }
    };

    void makeMove().catch((error) => {
      if (controller.signal.aborted) {
        return;
      }

      const message = error instanceof Error && error.message
        ? error.message
        : 'AI move failed. Start a new game to try again.';
      setAiStatus({ kind: 'failure', message });
    }).finally(() => {
      if (pendingAiAbortRef.current === controller) {
        pendingAiAbortRef.current = null;
      }
    });

    return () => {
      controller.abort();
      if (pendingAiAbortRef.current === controller) {
        pendingAiAbortRef.current = null;
      }
    };
  }, [mode, state]);

  const status = statusText(state);

  return (
    <main className="ttt-page">
      <h1>Tic-Tac-Toe</h1>

      <div className="ttt-mode-controls" role="group" aria-label="Game mode">
        <button
          id="mode-two-player"
          type="button"
          className={mode === 'two-player' ? 'active' : ''}
          onClick={() => switchMode('two-player')}
          aria-pressed={mode === 'two-player'}
        >
          Two Player
        </button>
        <button
          id="mode-vs-ai"
          type="button"
          className={mode === 'vs-ai' ? 'active' : ''}
          onClick={() => switchMode('vs-ai')}
          aria-pressed={mode === 'vs-ai'}
        >
          Vs AI
        </button>
      </div>

      <p id="status" aria-live="polite">
        {status}
      </p>

      {aiStatus.kind === 'auth-required' ? (
        <p className="ttt-ai-notice" data-testid="ttt-ai-auth-required" role="status" aria-live="polite">
          {aiStatus.message}
        </p>
      ) : null}

      {aiStatus.kind === 'failure' ? (
        <p className="ttt-ai-notice" data-testid="ttt-ai-failure" role="status" aria-live="polite">
          {aiStatus.message}
        </p>
      ) : null}

      <div id="board" role="grid" aria-label="Tic-tac-toe board">
        {state.board.map((cell, index) => (
          <button
            key={index}
            type="button"
            data-cell={index}
            aria-label={`Cell ${index}`}
            onClick={() => handleCellClick(index)}
          >
            {cell}
          </button>
        ))}
      </div>

      <button id="new-game" type="button" onClick={resetGame}>
        New Game
      </button>
    </main>
  );
}
