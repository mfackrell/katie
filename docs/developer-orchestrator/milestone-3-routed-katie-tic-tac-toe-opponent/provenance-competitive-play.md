# Milestone 3 Routed Tic-Tac-Toe AI Provenance and Competitive-Play Evidence

## Server-side provenance emitted per AI attempt

Each routed AI attempt emits a structured server log entry prefixed with:

- `[Milestone3TttAiAttempt]`

Each entry contains:

- `turnId`
- `requestId`
- `attempt`
- `provider`
- `model`
- `upstreamResponseId`
- `parseResult` (`valid`, `empty`, `malformed`)
- `legalMove` (`true`/`false`)
- `selectedMove`
- `outcome` (`success`, `retry`, `failure`)
- `failureReason`

This provides correlation between browser/API turn events and upstream routed provider/model/request outcomes.

## Required production provenance verification

For acceptance outside signed-out browser constraints:

1. Execute authenticated production turns in vs-AI mode.
2. Collect per-turn API records (`turnId`, final outcome, attempts).
3. Correlate each turn with server attempt logs by `turnId` and `requestId`.
4. Verify provider/model are routed dynamically (not fixed in tic-tac-toe code path).
5. Verify illegal/malformed outputs are retried and never auto-applied as moves.

## Competitive-play assessment requirements

- Run a recorded authenticated play session of multiple full games.
- Confirm move selections are derived from routed inference responses, not deterministic fixed priority.
- Include at least one observed non-trivial tactical response to human moves.
- Archive trace bundle:
  - game timeline (moves and statuses)
  - API outcomes (`success`, `auth_required`, `failure`)
  - provenance log excerpts for each O turn

## Release-governance evidence bundle

Before governed release sign-off, include:

- Immutable commit SHA tested.
- CI run ID and pass status for milestone tests.
- Independent QA reviewer sign-off.
- Production provenance and competitive-play trace references.

