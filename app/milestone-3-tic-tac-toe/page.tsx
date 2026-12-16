'use client';

import { useEffect, useRef, useState } from 'react';
import './styles.css';
import { chooseAiMove } from '@/lib/milestone-3-tic-tac-toe/ai';
import {
  createInitialState,
  type GameAction,
  type GameState,
  transition,
} from '@/lib/milestone-3-tic-tac-toe/engine';

type GameMode = 'two-player' | 'vs-ai';

const AI_DELAY_MS = 120;

function statusText(state: GameState): string {
  if (state.winner) {
    return `${state.winner} wins`;
  }

  if (state.isDraw) {
    return 'Draw';
  }

  return `${state.currentPlayer}'s turn`;
}

function applyAction(state: GameState, action: GameAction): GameState {
  return transition(state, action);
}

export default function Milestone3TicTacToePage() {
  const [mode, setMode] = useState<GameMode>('two-player');
  const [state, setState] = useState<GameState>(createInitialState);
  const pendingAiTimeoutRef = useRef<number | null>(null);

  const clearPendingAi = () => {
    if (pendingAiTimeoutRef.current !== null) {
      window.clearTimeout(pendingAiTimeoutRef.current);
      pendingAiTimeoutRef.current = null;
    }
  };

  const resetGame = () => {
    clearPendingAi();
    setState(createInitialState());
  };

  const switchMode = (nextMode: GameMode) => {
    clearPendingAi();
    setMode(nextMode);
    setState(createInitialState());
  };

  const handleCellClick = (index: number) => {
    setState((current) => {
      if (current.winner || current.isDraw) {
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

    if (state.currentPlayer !== 'O' || state.winner || state.isDraw) {
      return;
    }

    const selectedMove = chooseAiMove(state);

    if (selectedMove === null) {
      return;
    }

    pendingAiTimeoutRef.current = window.setTimeout(() => {
      setState((current) => {
        if (current.currentPlayer !== 'O' || current.winner || current.isDraw) {
          return current;
        }

        return applyAction(current, { type: 'play', index: selectedMove });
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
