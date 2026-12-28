# Milestone 3 routed tic-tac-toe opponent acceptance evidence

## Scope-preserving contract coverage

- Browser route remains `/milestone-3-tic-tac-toe` with required UI anchors (`h1`, mode buttons, status, board buttons, reset button).
- Two-player behavior remains engine-driven: alternating turns, overwrite prevention, win/draw detection, terminal freeze, reset/reload baseline.
- Vs-AI mode now calls server endpoint `/api/milestone-3-tic-tac-toe` for each O turn and never applies an unvalidated move.
- Signed-out or unauthorized AI calls return explicit auth-required outcomes; the board remains on the last legal human move.

## Immutable revision context

- Approved baseline SHA: `ef4fffab39b72c3c90c210b35d774fadc0c71b5c`.
- Current implementation/review SHA: `3fcc60d1f7f201238728189da8b32e3544ddedde`.
- Baseline ancestry check: `git merge-base --is-ancestor ef4fffab39b72c3c90c210b35d774fadc0c71b5c HEAD` returned success.

## Checks executed in this repair worker

- `node --import 'data:text/javascript,import dns from "node:dns";const o=dns.lookup.bind(dns);dns.lookup=(h,a,b)=>{if(typeof a==="function"){b=a;a={};}if(h==="localhost"){if(typeof b==="function")return b(null,"127.0.0.1",4);return;}return o(h,a,b);};const op=dns.promises.lookup.bind(dns.promises);dns.promises.lookup=async(h,...r)=>h==="localhost"?{address:"127.0.0.1",family:4}:op(h,...r);' node_modules/vitest/vitest.mjs run --cache=false tests/milestone-3-tic-tac-toe/game.spec.ts tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`

Observed local result in this worker: `2` test files passed, `9` tests passed.

## Trusted verifier snapshot available in repository context

- Source: `/trusted/review-findings.txt`.
- Deterministic stages: `typecheck passed`, `gate passed`, `browser passed`, `visual passed`, `game-model skipped`.
- Visual review bundle references `headSha: 3fcc60d1f7f201238728189da8b32e3544ddedde`.

## Independent QA acceptance package requirements

- Browser contract pass report for all approved scenarios in the saved contract hash `52bd503876655f18b9c8914f559ef62645b8e2729aed075eaf39dfaa9d7bcfe1`.
- API integration evidence showing malformed output handling, illegal-move rejection, bounded retries, and auth-protection behavior.
- Authenticated production provenance correlation log entries (see `provenance-competitive-play.md`) for every observed O turn.
- Observed competitive-play production assessment tied to those same turn records.
- Governed release record linking tested immutable revision SHA to deployed production revision SHA with independent reviewer sign-off before completion claim.

## Routed-turn verification evidence captured in this worker

- Integration test logs captured routed-attempt tuples with `turnId`, `attempt`, `routingRequestId`, `provider`, `model`, `upstreamRequestId`, legality result, and final move/failure outcome.
- Example successful routed turn from this run: `turnId=9929901c-5358-4350-90d8-6f773298a2d5`, attempts `1..3`, final legal move `4`, provider `openai`, model `test-model`, upstream request id `resp-eef1ae9b-62b8-44ce-9901-5ff449f542bf`.
- Example bounded failure from this run: `turnId=65e1c43f-d523-4ee5-9b22-56c1eb153376`, three illegal retries, explicit terminal reason `retry_exhausted`.

## Reviewer findings addressed in this repair

- Updated all immutable-SHA references to the current reviewed HEAD `3fcc60d1f7f201238728189da8b32e3544ddedde`.
- Added concrete routed-turn evidence rows and release-linkage status entries in `provenance-competitive-play.md`.
- Preserved production-only sign-off requirements: completion remains blocked until authenticated production provenance, competitive-play records, and deployed-SHA linkage artifacts are attached by independent QA/release governance.
