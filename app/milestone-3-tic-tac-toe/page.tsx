'use client';

import { useEffect, useRef, useState } from 'react';
import './styles.css';
import {
  AI_MODEL_OPTIONS,
  DEFAULT_AI_MODEL,
  requestAiMove,
} from '@/lib/milestone-3-tic-tac-toe/ai';
import {
  createInitialState,
  type GameAction,
  type GameState,
  legalMoves,
  transition,
} from '@/lib/milestone-3-tic-tac-toe/engine';

type GameMode = 'two-player' | 'vs-ai';

const AI_DELAY_MS = 120;

function statusText(state: GameState): string {
  return state.status;
}

function applyAction(state: GameState, action: GameAction): GameState {
  return transition(state, action);
}

export default function Milestone3TicTacToePage() {
  const [mode, setMode] = useState<GameMode>('two-player');
  const [aiModel, setAiModel] = useState<string>(DEFAULT_AI_MODEL);
  const [state, setState] = useState<GameState>(createInitialState);
  const [aiState, setAiState] = useState<'idle' | 'thinking' | 'auth-required' | 'failure'>('idle');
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
    setAiState('idle');
    setState(createInitialState());
  };

  const switchMode = (nextMode: GameMode) => {
    clearPendingAi();
    setAiState('idle');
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
      setAiState('idle');
      return;
    }

    if (state.currentPlayer !== 'O' || state.result !== 'in_progress') {
      if (state.currentPlayer === 'X' || state.result !== 'in_progress') {
        setAiState('idle');
      }
      return;
    }

    setAiState('thinking');
    const currentBoard = [...state.board];
    const currentLegalMoves = legalMoves(state.board);

    pendingAiTimeoutRef.current = window.setTimeout(() => {
      const abortController = new AbortController();
      pendingAiRequestRef.current = abortController;

      requestAiMove(
        {
          board: currentBoard,
          legalMoves: currentLegalMoves,
          model: aiModel,
        },
        abortController.signal,
      ).then((outcome) => {
        if (abortController.signal.aborted) {
          return;
        }

        pendingAiRequestRef.current = null;

        if (outcome.outcome === 'success') {
          setAiState('idle');
          setState((current) => {
            if (current.currentPlayer !== 'O' || current.result !== 'in_progress') {
              return current;
            }

            if (current.board[outcome.move] !== '') {
              return current;
            }

            return applyAction(current, { type: 'play', index: outcome.move });
          });
          return;
        }

        if (outcome.outcome === 'auth_required') {
          setAiState('auth-required');
          return;
        }

        setAiState('failure');
      });

      pendingAiTimeoutRef.current = null;
    }, AI_DELAY_MS);

    return () => {
      clearPendingAi();
    };
  }, [aiModel, mode, state]);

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

      {mode === 'vs-ai' && (
        <div className="ttt-ai-model-row">
          <label htmlFor="ai-model">AI model</label>
          <select
            id="ai-model"
            value={aiModel}
            onChange={(event) => setAiModel(event.target.value)}
            disabled={aiState === 'thinking'}
          >
            {AI_MODEL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {mode === 'vs-ai' && aiState === 'thinking' && (
        <p className="ttt-ai-thinking" data-testid="ttt-ai-pending" role="status">
          Katie is choosing O...
        </p>
      )}

      {mode === 'vs-ai' && aiState === 'auth-required' && (
        <p className="ttt-ai-notice" data-testid="ttt-ai-auth-required" role="status">
          Sign in to use the AI opponent.
        </p>
      )}

      {mode === 'vs-ai' && aiState === 'failure' && (
        <p className="ttt-ai-notice" data-testid="ttt-ai-failure" role="status">
          AI move failed. Try again or start a new game.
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
