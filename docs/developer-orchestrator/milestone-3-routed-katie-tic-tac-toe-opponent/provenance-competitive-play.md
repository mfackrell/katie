# Routed tic-tac-toe AI provenance and competitive-play evidence plan

## Server-side provenance fields implemented per attempt

`app/api/milestone-3-tic-tac-toe/route.ts` records each routed attempt with:

- `turnId`
- `attempt`
- `routingRequestId`
- `provider`
- `model`
- `upstreamRequestId` (provider response/request identifier when available)
- `legality` (`valid`, `malformed`, `illegal`, `provider_error`)
- `retryable`
- `outcome` (`success`, `retry`, `failed`)
- `move` (when present)
- `failureReason` (when present)

The same attempt array is returned in endpoint JSON responses for QA correlation with observed game turns.

## Competitive-play verification mechanism (post-deploy)

Authenticated production runs must correlate observed turn-by-turn board states with server attempt provenance (`turnId` + `routingRequestId`) and confirm:

- O moves are not scripted/fixed-priority fallback behavior.
- O moves are legal and originate from routed provider/model decisions.
- Strategically unsafe legal outputs that allow immediate X wins (when avoidable) are retried and logged as failed attempt legality.
- Retry/failure paths preserve legal board state when no valid move is produced.

## DUE AFTER DEPLOYMENT

- Authenticated production evidence package with real routed provider/model/request IDs tied to observed turns.
- Independent competitive-play assessment report over production-routed turns.
- Signed independent QA verdict and governed release package correlation artifacts.
