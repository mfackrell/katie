# Milestone 3 Routed Tic-Tac-Toe AI Acceptance Evidence

## Scope and contract

- Route preserved at `/milestone-3-tic-tac-toe` with baseline controls/status/board/reset.
- Two-player mode remains unchanged (alternating turns, overwrite prevention, win/draw lock, reset).
- Vs-AI mode now requests O turns from `POST /api/milestone-3-tic-tac-toe`.
- AI move is applied only when server response is explicit `outcome: "success"` with a legal move.
- Signed-out or unauthorized requests show explicit in-page auth-required/failure state and keep board unchanged.

## Checks implemented in this milestone

- `tests/milestone-3-tic-tac-toe/game.spec.ts`
  - Core rules: legal play, overwrite block, win/draw terminal behavior, reset and mode transitions.
  - Routed AI turn logic: structured parsing, illegal output handling, bounded retries, provider-failure handling.
- `tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`
  - API request validation and legal-move list validation.
  - Auth/metering gate behavior (anonymous blocked; unauthorized/session-unavailable outcomes surfaced).
  - Success and failure payload contracts for client-side vs-AI turn handling.

## Browser acceptance checkpoints

Use the bound contract scenarios for signed-out browser checks:

1. Initial baseline page contract remains intact.
2. Two-player alternation and overwrite prevention remain intact.
3. Signed-out vs-AI click shows `data-testid="ttt-ai-auth-required"` and does not place `O`.
4. New game after failed AI turn resets board and status to `X's turn`.
5. Reload returns fresh game state baseline.

## Independent QA evidence required before release

- CI evidence showing typecheck plus milestone tests passing at immutable revision.
- Independent QA run log for the browser contract scenarios above.
- Signed record linking tested revision SHA to release candidate/deployment SHA.
- Confirmation that no out-of-scope paths were modified.

