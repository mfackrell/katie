# Milestone 3 routed tic-tac-toe opponent acceptance evidence

## Scope-preserving contract coverage

- Browser route remains `/milestone-3-tic-tac-toe` with required UI anchors (`h1`, mode buttons, status, board buttons, reset button).
- Two-player behavior remains engine-driven: alternating turns, overwrite prevention, win/draw detection, terminal freeze, reset/reload baseline.
- Vs-AI mode now calls server endpoint `/api/milestone-3-tic-tac-toe` for each O turn and never applies an unvalidated move.
- Signed-out or unauthorized AI calls return explicit auth-required outcomes; the board remains on the last legal human move.

## Automated checks for this increment

- `node node_modules/vitest/vitest.mjs run tests/milestone-3-tic-tac-toe/game.spec.ts`
- `node node_modules/vitest/vitest.mjs run tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`

## Independent QA acceptance package requirements

- Browser contract pass report for all approved scenarios in the saved contract hash `52bd503876655f18b9c8914f559ef62645b8e2729aed075eaf39dfaa9d7bcfe1`.
- API integration evidence showing malformed output handling, illegal-move rejection, bounded retries, and auth-protection behavior.
- Production provenance correlation log entry references (see `provenance-competitive-play.md`) for every observed O turn.
- Governed release record linking tested immutable revision SHA to deployed production revision SHA before completion claim.
