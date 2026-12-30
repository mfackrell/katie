# Routed AI provenance and competitive-play evidence

## Server-side provenance record contract

For each routed O-turn request, capture and retain these fields for independent QA correlation:

- `turnId`
- `attempt`
- `routingRequestId`
- `provider`
- `model`
- `upstreamRequestId`
- `legality` (`valid`, `malformed`, `illegal`, `provider_failure`, `routing_failure`)
- `retryable`
- terminal outcome (`move=<index>` or explicit failure reason)

These values are emitted by `app/api/milestone-3-tic-tac-toe/route.ts` in response payloads (`attempts`, `provenance`) and server logs (`[TicTacToe AI] ...`).

Model-selection controls enforced by the route:

- only values offered by `AI_MODEL_OPTIONS` are accepted;
- default selection is `anthropic/claude-sonnet-5-5` when request model is omitted;
- router execution remains in the ordinary `chooseProvider` path but is constrained to the selected provider/model pair;
- attempts are bounded (`max 3`) with `20s` per-attempt timeout and `45s` turn deadline.

## Production provenance evidence required for sign-off

Independent QA must attach authenticated production records for at least one full observed game, with one row per O-turn attempt containing all fields above.

Required validations on that evidence:

- every applied O move is legal for that turn’s validated legal-move set;
- malformed/illegal/retryable-failure attempts are visible in bounded retry chains;
- provider/model/request identifiers correlate to routed live inference attempts.

## Competitive-play production assessment required for sign-off

Independent QA must run authenticated production human-vs-AI sessions and attach:

- varied opening sequences/fork pressure scenarios;
- correlated routed turn IDs per game;
- observation notes showing non-scripted behavior across routed turns;
- reviewer identity and timestamp for each assessed game.

## Governed release linkage required for sign-off

Release governance must attach:

- tested immutable revision reference from CI;
- deployed production revision reference;
- independent reviewer sign-off that assessed behavior and provenance evidence map to the deployed revision.

Completion is blocked until provenance evidence, competitive-play evidence, and governed release linkage are all attached by independent QA/release operations.
