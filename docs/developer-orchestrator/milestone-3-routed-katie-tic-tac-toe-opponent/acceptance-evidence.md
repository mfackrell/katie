# Milestone 3 acceptance evidence (development stage)

## Implemented behavior in this revision

- `/milestone-3-tic-tac-toe` keeps baseline UI anchors and gameplay rules.
- `two-player` mode remains local and unchanged (turn alternation, overwrite blocking, win/draw lock, reset).
- `vs-ai` mode now requests every O turn from `/api/milestone-3-tic-tac-toe` with board + legal moves.
- The server endpoint validates request shape, board legality, and legal-move membership before applying O.
- Routed provider responses are parsed as strict structured move output with bounded retries.
- Malformed, illegal, empty, or retryable provider failures exhaust into an explicit visible in-page AI failure state.
- Strategically unsafe legal moves that allow immediate X wins (when safer legal alternatives exist) are rejected and retried.
- Auth failures return explicit `auth_required`; the board remains at the last valid human move and status remains `O's turn`.

## Development-time checks executed

- `NODE_OPTIONS="--import=data:text/javascript,import%20dns%20from'node%3Adns'%3Bconst%20o%3Ddns.lookup.bind(dns)%3Bdns.lookup%3D(h%2Ca%2Cb)%3D%3E%7Bif(typeof%20a%3D%3D%3D'function')%7Bb%3Da%3Ba%3Dundefined%7Dif(h%3D%3D%3D'localhost')%7Bif(b)%7Bb(null%2C'127.0.0.1'%2C4)%3Breturn%7Dreturn%7Dreturn%20o(h%2Ca%2Cb)%7D%3Bconst%20p%3Ddns.promises.lookup.bind(dns.promises)%3Bdns.promises.lookup%3Dasync(h%2Ca)%3D%3Eh%3D%3D%3D'localhost'%3F%7Baddress%3A'127.0.0.1'%2Cfamily%3A4%7D%3Ap(h%2Ca)%3B" ./node_modules/.bin/vitest run --cache=false tests/milestone-3-tic-tac-toe/game.spec.ts tests/integration/milestone-3-tic-tac-toe/tic-tac-toe.spec.ts`

## Covered acceptance evidence by automation

- Engine/game baseline behavior preservation (win/draw/reset/illegal move handling).
- Routed AI move parsing and legality enforcement.
- Strategic unsafe-move retry for immediate-loss blunders.
- Bounded retry behavior for malformed/illegal/provider-error outcomes.
- Explicit auth-required blocking before paid inference.
- Explicit failure outcome without fabricated board progress.

## DUE AFTER DEPLOYMENT

- Independent production-browser acceptance execution and signed review.
- Governed release evidence linking tested immutable revision to deployed production revision.
- Full production CI/release receipts and deployment platform provenance records.
