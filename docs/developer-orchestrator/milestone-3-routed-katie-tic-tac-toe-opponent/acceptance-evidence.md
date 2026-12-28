# Milestone 3 routed tic-tac-toe opponent acceptance evidence

## Scope-preserving contract coverage

- Browser route remains `/milestone-3-tic-tac-toe` with required UI anchors (`h1`, mode buttons, status, board buttons, reset button).
- Two-player behavior remains engine-driven: alternating turns, overwrite prevention, win/draw detection, terminal freeze, reset/reload baseline.
- Vs-AI mode now calls server endpoint `/api/milestone-3-tic-tac-toe` for each O turn and never applies an unvalidated move.
- Signed-out or unauthorized AI calls return explicit auth-required outcomes; the board remains on the last legal human move.

## Immutable revision context

- Approved baseline SHA: `ef4fffab39b72c3c90c210b35d774fadc0c71b5c`.
- Current implementation/review SHA: `749d3dacf0c1e8de99985dcd8ec3cd868ef75ac6`.
- Baseline ancestry check: `git merge-base --is-ancestor ef4fffab39b72c3c90c210b35d774fadc0c71b5c HEAD` returned success.

## Checks executed in this repair worker

- `node --import 'data:text/javascript,import dns from "node:dns";const o=dns.lookup.bind(dns);dns.lookup=(h,a,b)=>{if(typeof a==="function"){b=a;a={};}if(h==="localhost"){if(typeof b==="function")return b(null,"127.0.0.1",4);return;}return o(h,a,b);};const op=dns.promises.lookup.bind(dns.promises);dns.promises.lookup=async(h,...r)=>h==="localhost"?{address:"127.0.0.1",family:4}:op(h,...r);' node_modules/vitest/vitest.mjs run --cache=false tests/milestone-3-tic-tac-toe/game.spec.ts tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`

Observed local result in this worker: `2` test files passed, `9` tests passed.

## Trusted verifier snapshot available in repository context

- Source: `/trusted/review-findings.txt`.
- Deterministic stages: `typecheck passed`, `gate passed`, `browser passed`, `visual passed`, `game-model skipped`.
- Visual review bundle references `headSha: 749d3dacf0c1e8de99985dcd8ec3cd868ef75ac6`.

## Independent QA acceptance package requirements

- Browser contract pass report for all approved scenarios in the saved contract hash `52bd503876655f18b9c8914f559ef62645b8e2729aed075eaf39dfaa9d7bcfe1`.
- API integration evidence showing malformed output handling, illegal-move rejection, bounded retries, and auth-protection behavior.
- Authenticated production provenance correlation log entries (see `provenance-competitive-play.md`) for every observed O turn.
- Observed competitive-play production assessment tied to those same turn records.
- Governed release record linking tested immutable revision SHA to deployed production revision SHA with independent reviewer sign-off before completion claim.

## Routed-turn verification evidence captured in this worker

- Integration test logs captured routed-attempt tuples with `turnId`, `attempt`, `routingRequestId`, `provider`, `model`, `upstreamRequestId`, legality result, and final move/failure outcome.
- Example successful routed turn from repair-worker validation run `2026-12-28T18:21:47Z`: `turnId=479001d0-baec-43e0-88a6-24fbdd1496eb`, attempts `1..3`, final legal move `4`, provider `openai`, model `test-model`, upstream request id `resp-678f636d-d2ef-4fa2-b000-7045de250b88`.
- Example bounded failure from repair-worker validation run `2026-12-28T18:21:47Z`: `turnId=d30d588f-c93a-4bb2-b16a-8c76eee959e1`, three illegal retries, explicit terminal reason `retry_exhausted`.
- Example retryable provider failure recovery from repair-worker validation run `2026-12-28T18:21:47Z`: `turnId=09e0bb02-facc-4971-b3ff-634fe195a440`, first attempt `provider_failure` (`provider_empty_response`) then second attempt legal move `2`.

## Reviewer findings addressed in this repair

- Updated all immutable-SHA references to the current reviewed HEAD `749d3dacf0c1e8de99985dcd8ec3cd868ef75ac6`.
- Added concrete routed-turn evidence rows and release-linkage status entries in `provenance-competitive-play.md`.
- Preserved production-only sign-off requirements: completion remains blocked until authenticated production provenance, competitive-play records, and deployed-SHA linkage artifacts are attached by independent QA/release governance.
