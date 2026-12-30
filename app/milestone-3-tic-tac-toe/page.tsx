'use client';

import { useEffect, useRef, useState } from 'react';
import './styles.css';
import {
  createAiTurnId,
  listLegalMoves,
  requestRoutedAiMove,
  type AiTurnResult,
} from '@/lib/milestone-3-tic-tac-toe/ai';
import {
  createInitialState,
  type GameAction,
  type GameState,
  transition,
} from '@/lib/milestone-3-tic-tac-toe/engine';

type GameMode = 'two-player' | 'vs-ai';

const AI_DELAY_MS = 120;

type AiUiState =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'success'; provider?: string; model?: string }
  | { kind: 'auth_required'; message: string }
  | { kind: 'failure'; message: string };

function statusText(state: GameState): string {
  return state.status;
}

function applyAction(state: GameState, action: GameAction): GameState {
  return transition(state, action);
}

export default function Milestone3TicTacToePage() {
  const [mode, setMode] = useState<GameMode>('two-player');
  const [state, setState] = useState<GameState>(createInitialState);
  const [aiUiState, setAiUiState] = useState<AiUiState>({ kind: 'idle' });
  const pendingAiTimeoutRef = useRef<number | null>(null);
  const pendingAiRequestRef = useRef<AbortController | null>(null);

  const clearPendingAi = () => {
    if (pendingAiTimeoutRef.current !== null) {
      window.clearTimeout(pendingAiTimeoutRef.current);
      pendingAiTimeoutRef.current = null;
    }

    if (pendingAiRequestRef.current) {
      pendingAiRequestRef.current.abort();
      pendingAiRequestRef.current = null;
    }
  };

  const resetGame = () => {
    clearPendingAi();
    setAiUiState({ kind: 'idle' });
    setState(createInitialState());
  };

  const switchMode = (nextMode: GameMode) => {
    clearPendingAi();
    setAiUiState({ kind: 'idle' });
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

      return applyAction(current, { type: 'play', index });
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

    const legalMoves = listLegalMoves(state.board);
    if (legalMoves.length === 0) {
      return;
    }

    const boardSnapshot = [...state.board];
    const turnId = createAiTurnId();
    setAiUiState({ kind: 'pending' });

    pendingAiTimeoutRef.current = window.setTimeout(() => {
      const controller = new AbortController();
      pendingAiRequestRef.current = controller;

      void requestRoutedAiMove({
        board: boardSnapshot,
        legalMoves,
        turnId,
        signal: controller.signal,
      })
        .then((result: AiTurnResult) => {
          pendingAiRequestRef.current = null;

          if (result.outcome === 'success') {
            setState((current) => {
              if (current.currentPlayer !== 'O' || current.result !== 'in_progress') {
                return current;
              }

              const sameBoard = current.board.every((cell, index) => cell === boardSnapshot[index]);
              if (!sameBoard) {
                return current;
              }

              return applyAction(current, { type: 'play', index: result.move });
            });

            setAiUiState({
              kind: 'success',
              provider: result.provider,
              model: result.model,
            });
            return;
          }

          if (result.outcome === 'auth_required') {
            setAiUiState({ kind: 'auth_required', message: result.message });
            return;
          }

          setAiUiState({ kind: 'failure', message: result.message });
        })
        .catch((error: unknown) => {
          pendingAiRequestRef.current = null;
          const aborted = error instanceof Error && error.name === 'AbortError';
          if (aborted) {
            return;
          }

          setAiUiState({ kind: 'failure', message: 'AI move request failed before completion.' });
        });

      pendingAiTimeoutRef.current = null;
    }, AI_DELAY_MS);

    return () => {
      clearPendingAi();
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

      {mode === 'vs-ai' && aiUiState.kind === 'pending' && (
        <p className="ttt-ai-state ttt-ai-pending" data-testid="ttt-ai-pending" aria-live="polite">
          Katie is choosing O...
        </p>
      )}
      {mode === 'vs-ai' && aiUiState.kind === 'auth_required' && (
        <p className="ttt-ai-state ttt-ai-auth-required" data-testid="ttt-ai-auth-required" aria-live="polite">
          {aiUiState.message}
        </p>
      )}
      {mode === 'vs-ai' && aiUiState.kind === 'failure' && (
        <p className="ttt-ai-state ttt-ai-failure" data-testid="ttt-ai-failure" aria-live="polite">
          {aiUiState.message}
        </p>
      )}
      {mode === 'vs-ai' && aiUiState.kind === 'success' && (
        <p className="ttt-ai-state ttt-ai-success" data-testid="ttt-ai-success" aria-live="polite">
          Routed move applied{aiUiState.provider && aiUiState.model ? ` (${aiUiState.provider}/${aiUiState.model})` : ''}.
        </p>
      )}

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
