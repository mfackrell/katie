# Milestone 3 routed tic-tac-toe opponent acceptance evidence

## Scope-preserving contract coverage

- Browser route remains `/milestone-3-tic-tac-toe` with required UI anchors (`h1`, mode buttons, status, board buttons, reset button).
- Two-player behavior remains engine-driven: alternating turns, overwrite prevention, win/draw detection, terminal freeze, reset/reload baseline.
- Vs-AI mode now calls server endpoint `/api/milestone-3-tic-tac-toe` for each O turn and never applies an unvalidated move.
- Signed-out or unauthorized AI calls return explicit auth-required outcomes; the board remains on the last legal human move.

## Immutable revision context

- Approved baseline SHA: `ef4fffab39b72c3c90c210b35d774fadc0c71b5c`.
- Current implementation/review SHA: `de441e031660ca671f85a045d977343818e85534`.
- Baseline ancestry check: `git merge-base --is-ancestor ef4fffab39b72c3c90c210b35d774fadc0c71b5c HEAD` returned success.

## Checks executed in this repair worker

- `node node_modules/vitest/vitest.mjs run tests/milestone-3-tic-tac-toe/game.spec.ts`
- `node node_modules/vitest/vitest.mjs run tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`
- `node node_modules/vitest/vitest.mjs run tests/milestone-3-tic-tac-toe/game.spec.ts tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`

Observed local result in this worker: startup failure `getaddrinfo EAI_AGAIN localhost` before test execution.

## Trusted verifier snapshot available in repository context

- Source: `/trusted/review-findings.txt`.
- Deterministic stages: `typecheck passed`, `gate passed`, `browser passed`, `visual passed`, `game-model skipped`.
- Visual review bundle references `headSha: de441e031660ca671f85a045d977343818e85534`.

## Independent QA acceptance package requirements

- Browser contract pass report for all approved scenarios in the saved contract hash `52bd503876655f18b9c8914f559ef62645b8e2729aed075eaf39dfaa9d7bcfe1`.
- API integration evidence showing malformed output handling, illegal-move rejection, bounded retries, and auth-protection behavior.
- Authenticated production provenance correlation log entries (see `provenance-competitive-play.md`) for every observed O turn.
- Observed competitive-play production assessment tied to those same turn records.
- Governed release record linking tested immutable revision SHA to deployed production revision SHA with independent reviewer sign-off before completion claim.

## Open evidence items blocking independent acceptance

- Production routed-turn provenance records are not yet attached in-repo for this SHA.
- Production competitive-play observation records are not yet attached in-repo for this SHA.
- Tested SHA ↔ deployed production SHA linkage and reviewer sign-off artifact are not yet attached in-repo for this SHA.
