# Milestone 3 acceptance evidence (development stage)

## Implemented behavior in this revision

- `/milestone-3-tic-tac-toe` keeps baseline UI anchors and gameplay rules.
- `two-player` mode remains local and unchanged (turn alternation, overwrite blocking, win/draw lock, reset).
- `vs-ai` mode now requests every O turn from `/api/milestone-3-tic-tac-toe` with board + legal moves.
- The server endpoint validates request shape, board legality, and legal-move membership before applying O.
- Routed provider responses are parsed as strict structured move output with bounded retries.
- Malformed, illegal, empty, or retryable provider failures exhaust into an explicit visible in-page AI failure state.
- Auth failures return explicit `auth_required`; the board remains at the last valid human move and status remains `O's turn`.

## Development-time checks executed

- `node --input-type=module -e "...startVitest('test', ['tests/milestone-3-tic-tac-toe/game.spec.ts','tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts'], { cache:false, maxWorkers:1, minWorkers:1, allowOnly:false }, { resolve:{ alias:{ '@': process.cwd() } } })..."`
- The inline runner includes a local DNS shim (`localhost -> 127.0.0.1`) required by this isolated worker so Vitest can start without writing cache outside approved paths.

## Covered acceptance evidence by automation

- Engine/game baseline behavior preservation (win/draw/reset/illegal move handling).
- Routed AI move parsing and legality enforcement.
- Bounded retry behavior for malformed/illegal/provider-error outcomes.
- Explicit auth-required blocking before paid inference.
- Explicit failure outcome without fabricated board progress.

## DUE AFTER DEPLOYMENT

- Independent production-browser acceptance execution and signed review.
- Governed release evidence linking tested immutable revision to deployed production revision.
- Full production CI/release receipts and deployment platform provenance records.
