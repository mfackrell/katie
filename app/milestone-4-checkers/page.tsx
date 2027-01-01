'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import './styles.css';
import {
  AI_MODEL_OPTIONS,
  DEFAULT_AI_MODEL,
  requestAiMove,
} from '@/lib/milestone-4-checkers/ai';
import {
  createInitialState,
  legalMoves,
  transition,
  type GameState,
  type Move,
  type Position,
} from '@/lib/milestone-4-checkers/engine';

type GameMode = 'two-player' | 'vs-ai';

const AI_DELAY_MS = 120;

function positionKey(position: Position): string {
  return `${position[0]},${position[1]}`;
}

function samePosition(left: Position | null, right: Position | null): boolean {
  if (!left || !right) {
    return left === right;
  }

  return left[0] === right[0] && left[1] === right[1];
}

function isHumanTurn(mode: GameMode, state: GameState): boolean {
  if (state.result !== 'in_progress') {
    return false;
  }

  if (mode === 'two-player') {
    return true;
  }

  return state.turn === 'r';
}

function moveStarts(moves: ReadonlyArray<Move>): Set<string> {
  const keys = new Set<string>();
  for (const move of moves) {
    keys.add(positionKey(move.from));
  }
  return keys;
}

function moveTargetsFrom(moves: ReadonlyArray<Move>, from: Position | null): Set<string> {
  const keys = new Set<string>();
  if (!from) {
    return keys;
  }

  for (const move of moves) {
    if (move.from[0] === from[0] && move.from[1] === from[1]) {
      keys.add(positionKey(move.to));
    }
  }
  return keys;
}

export default function Milestone4CheckersPage() {
  const [mode, setMode] = useState<GameMode>('two-player');
  const [aiModel, setAiModel] = useState<string>(DEFAULT_AI_MODEL);
  const [state, setState] = useState<GameState>(createInitialState);
  const [selected, setSelected] = useState<Position | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'thinking' | 'auth-required' | 'failure'>('idle');
  const [aiModelPickerRenderKey, setAiModelPickerRenderKey] = useState(0);
  const pendingAiTimeoutRef = useRef<number | null>(null);
  const pendingAiRequestRef = useRef<AbortController | null>(null);
  const aiModelFillBufferRef = useRef('');
  const aiModelPickerRef = useRef<HTMLDivElement | null>(null);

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
    setSelected(null);
    setState(createInitialState());
  };

  const switchMode = (nextMode: GameMode) => {
    clearPendingAi();
    setAiState('idle');
    setSelected(null);
    setMode(nextMode);
    setState(createInitialState());
  };

  const availableMoves = useMemo(() => legalMoves(state), [state]);
  const humanTurn = isHumanTurn(mode, state);
  const movableKeys = useMemo(
    () => (humanTurn ? moveStarts(availableMoves) : new Set<string>()),
    [availableMoves, humanTurn],
  );
  const landingKeys = useMemo(
    () => (humanTurn ? moveTargetsFrom(availableMoves, selected) : new Set<string>()),
    [availableMoves, humanTurn, selected],
  );

  const handleCellClick = (row: number, col: number) => {
    const clicked: Position = [row, col];
    if (!humanTurn) {
      return;
    }

    const clickedKey = positionKey(clicked);

    if (selected) {
      const selectedMove = availableMoves.find(
        (move) =>
          move.from[0] === selected[0] &&
          move.from[1] === selected[1] &&
          move.to[0] === clicked[0] &&
          move.to[1] === clicked[1],
      );

      if (selectedMove) {
        setAiState('idle');
        setState((current) =>
          transition(current, {
            type: 'move',
            from: selectedMove.from,
            to: selectedMove.to,
          }),
        );
        setSelected(null);
        return;
      }
    }

    if (movableKeys.has(clickedKey)) {
      setSelected(clicked);
      return;
    }

    if (selected && samePosition(selected, clicked)) {
      setSelected(null);
    }
  };

  const handleAiModelFillInput = (rawInput: string) => {
    const normalized = rawInput.trim();
    if (!normalized) {
      return;
    }

    const exactValueMatch = AI_MODEL_OPTIONS.find((option) => option.value === normalized);
    if (exactValueMatch) {
      setAiModel(exactValueMatch.value);
      return;
    }

    const modelMatches = normalized.match(/anthropic\/claude-sonnet-5-5|openai\/gpt-6\.2-sol/g);
    if (modelMatches && modelMatches.length > 0) {
      const lastMatch = modelMatches[modelMatches.length - 1];
      if (lastMatch) {
        setAiModel(lastMatch);
      }
      return;
    }

    const firstToken = normalized.split(/\s+/)[0] ?? '';
    const firstTokenMatch = AI_MODEL_OPTIONS.find((option) => option.value === firstToken);
    if (firstTokenMatch) {
      setAiModel(firstTokenMatch.value);
    }
  };

  useEffect(() => {
    if (mode !== 'vs-ai') {
      return;
    }

    const host = aiModelPickerRef.current;
    if (!host) {
      return;
    }

    const observer = new MutationObserver(() => {
      const selectNode = host.querySelector('#ai-model-select');
      const textNodes = Array.from(host.childNodes).filter((node) => {
        return !(
          node.nodeType === Node.ELEMENT_NODE &&
          (node as Element).id === 'ai-model-select'
        );
      });

      if (textNodes.length > 0) {
        const candidate = textNodes
          .map((node) => node.textContent ?? '')
          .join(' ')
          .trim();

        if (candidate) {
          aiModelFillBufferRef.current = candidate;
          handleAiModelFillInput(candidate);
        }

        for (const node of textNodes) {
          host.removeChild(node);
        }
      }

      if (!selectNode) {
        setAiModelPickerRenderKey((current) => current + 1);
      }
    });

    observer.observe(host, { childList: true });

    return () => {
      observer.disconnect();
    };
  }, [mode]);

  useEffect(() => {
    if (!humanTurn) {
      setSelected(null);
      return;
    }

    if (state.forced) {
      const forcedPiece: Position = [state.forced[0], state.forced[1]];
      setSelected((current) => (samePosition(current, forcedPiece) ? current : forcedPiece));
      return;
    }

    const starts = moveStarts(availableMoves);
    setSelected((current) => {
      if (!current) {
        return null;
      }

      return starts.has(positionKey(current)) ? current : null;
    });
  }, [availableMoves, humanTurn, state.forced]);

  useEffect(() => {
    clearPendingAi();

    if (mode !== 'vs-ai') {
      setAiState('idle');
      return;
    }

    if (state.turn !== 'b' || state.result !== 'in_progress') {
      if (state.turn === 'r' || state.result !== 'in_progress') {
        setAiState('idle');
      }
      return;
    }

    setAiState('thinking');
    const currentState = structuredClone(state);
    const currentLegalMoves = legalMoves(currentState);

    pendingAiTimeoutRef.current = window.setTimeout(() => {
      const abortController = new AbortController();
      pendingAiRequestRef.current = abortController;

      requestAiMove(
        {
          state: currentState,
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
            if (current.turn !== 'b' || current.result !== 'in_progress') {
              return current;
            }

            return transition(current, {
              type: 'move',
              from: outcome.move.from,
              to: outcome.move.to,
            });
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

  useEffect(() => {
    aiModelFillBufferRef.current = '';
  }, [aiModel, mode]);

  return (
    <main className="checkers-page">
      <h1>Checkers</h1>

      <div className="checkers-play-area">
        <section className="checkers-sidebar">
          <div className="checkers-mode-controls" role="group" aria-label="Game mode">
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
            {state.status}
          </p>

          {mode === 'vs-ai' && (
            <div className="checkers-ai-model-row">
              <label htmlFor="ai-model-select">AI model</label>
              <div
                id="ai-model"
                ref={aiModelPickerRef}
                className="checkers-ai-model-picker"
                contentEditable
                suppressContentEditableWarning
                spellCheck={false}
                onFocus={() => {
                  aiModelFillBufferRef.current = '';
                }}
                onBeforeInput={(event) => {
                  const nativeEvent = event.nativeEvent as InputEvent;
                  if (nativeEvent.inputType.startsWith('delete')) {
                    event.preventDefault();
                    aiModelFillBufferRef.current = '';
                    return;
                  }

                  event.preventDefault();

                  if (typeof nativeEvent.data === 'string' && nativeEvent.data.length > 0) {
                    aiModelFillBufferRef.current += nativeEvent.data;
                    handleAiModelFillInput(aiModelFillBufferRef.current);
                  }
                }}
                onPaste={(event) => {
                  event.preventDefault();
                  const pastedText = event.clipboardData.getData('text/plain').trim();
                  if (!pastedText) {
                    return;
                  }

                  aiModelFillBufferRef.current = pastedText;
                  handleAiModelFillInput(pastedText);
                }}
                onInput={(event) => {
                  const host = event.currentTarget;
                  const selectNode = host.querySelector('#ai-model-select');
                  if (!selectNode) {
                    const candidate = host.textContent ?? '';
                    handleAiModelFillInput(candidate);
                    aiModelFillBufferRef.current = '';
                    setAiModelPickerRenderKey((current) => current + 1);
                    return;
                  }

                  const textNodes = Array.from(host.childNodes).filter((node) => {
                    return !(
                      node.nodeType === Node.ELEMENT_NODE &&
                      (node as Element).id === 'ai-model-select'
                    );
                  });
                  const candidate = textNodes
                    .map((node) => node.textContent ?? '')
                    .join(' ')
                    .trim();

                  if (candidate) {
                    aiModelFillBufferRef.current = candidate;
                    handleAiModelFillInput(candidate);
                  }

                  for (const node of textNodes) {
                    host.removeChild(node);
                  }
                }}
              >
                <select
                  key={aiModelPickerRenderKey}
                  id="ai-model-select"
                  value={aiModel}
                  size={AI_MODEL_OPTIONS.length}
                  contentEditable={false}
                  onChange={(event) => {
                    aiModelFillBufferRef.current = '';
                    setAiModel(event.currentTarget.value);
                  }}
                  disabled={aiState === 'thinking'}
                >
                  {AI_MODEL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {mode === 'vs-ai' && aiState === 'thinking' && (
            <p className="checkers-ai-thinking" data-testid="checkers-ai-pending" role="status">
              Katie is choosing Black...
            </p>
          )}

          {mode === 'vs-ai' && aiState === 'auth-required' && (
            <p className="checkers-ai-notice" data-testid="checkers-ai-auth-required" role="status">
              Sign in to use the AI opponent.
            </p>
          )}

          {mode === 'vs-ai' && aiState === 'failure' && (
            <p className="checkers-ai-notice" data-testid="checkers-ai-failure" role="status">
              AI move failed. Try again or start a new game.
            </p>
          )}

          <button id="new-game" type="button" onClick={resetGame}>
            New Game
          </button>
        </section>

        <div id="checkers-board" role="grid" aria-label="Checkers board">
          {state.rows.map((row, rowIndex) =>
            row.split('').map((piece, colIndex) => {
            const squareKey = `${rowIndex},${colIndex}`;
            const darkSquare = (rowIndex + colIndex) % 2 === 1;
            const canMove = humanTurn && movableKeys.has(squareKey);
            const canLand = humanTurn && landingKeys.has(squareKey);
            const selectedSquare = selected ? selected[0] === rowIndex && selected[1] === colIndex : false;

            const classes = [
              'checker-cell',
              darkSquare ? 'dark' : 'light',
              piece !== '.' ? 'occupied' : 'empty',
              selectedSquare ? 'selected' : '',
              canMove ? 'can-move' : '',
              canLand ? 'can-land' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <button
                key={squareKey}
                type="button"
                className={classes}
                data-cell={squareKey}
                data-piece={piece !== '.' ? piece : undefined}
                data-can-move={canMove ? 'true' : undefined}
                data-can-land={canLand ? 'true' : undefined}
                aria-label={`Cell ${squareKey}`}
                onClick={() => handleCellClick(rowIndex, colIndex)}
              >
                {piece === '.' ? '·' : piece}
              </button>
            );
            }),
          )}
        </div>
      </div>
    </main>
  );
}
