# Routed AI provenance and competitive-play evidence

## Immutable reference and current status

- Baseline SHA: `ef4fffab39b72c3c90c210b35d774fadc0c71b5c`.
- Current SHA under review: `3fcc60d1f7f201238728189da8b32e3544ddedde`.
- Trusted verifier summary source: `/trusted/review-findings.txt`.
- Independent review status for this increment remains `CHANGES_REQUESTED` until production evidence artifacts below are attached.

## Required per-turn provenance fields

Each production O-turn attempt must be independently correlatable with:

- `turnId`
- `attempt` number
- `routingRequestId`
- selected `provider`
- selected `model`
- upstream provider request/response identifier (`upstreamRequestId`)
- legality outcome (`valid`, `malformed`, `illegal`, `provider_failure`, `routing_failure`)
- retryability flag
- final applied move or terminal failure reason

The API route returns these fields in `attempts` (and `provenance` on success) and emits server logs for independent QA correlation.

## Production provenance evidence register (required artifact)

Attach authenticated production records for at least one full observed game as rows containing:

| turnId | attempt | routingRequestId | provider | model | upstreamRequestId | legality | retryable | appliedMoveOrFailure |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` | `pending-independent-qa-production-capture` |

Worker integration evidence captured during this repair (provider stand-ins; non-production) for QA correlation format validation:

| turnId | attempt | routingRequestId | provider | model | upstreamRequestId | legality | retryable | appliedMoveOrFailure |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `9929901c-5358-4350-90d8-6f773298a2d5` | `1` | `9929901c-5358-4350-90d8-6f773298a2d5:attempt-1` | `openai` | `test-model` | `resp-3b42e606-c7f6-4726-8dc1-5aa9173a8b90` | `malformed` | `true` | `malformed_json` |
| `9929901c-5358-4350-90d8-6f773298a2d5` | `2` | `9929901c-5358-4350-90d8-6f773298a2d5:attempt-2` | `openai` | `test-model` | `resp-8d92cf70-b2b6-4488-99d3-d27dc37f64a9` | `malformed` | `true` | `schema_invalid_move` |
| `9929901c-5358-4350-90d8-6f773298a2d5` | `3` | `9929901c-5358-4350-90d8-6f773298a2d5:attempt-3` | `openai` | `test-model` | `resp-eef1ae9b-62b8-44ce-9901-5ff449f542bf` | `valid` | `false` | `move=4` |
| `65e1c43f-d523-4ee5-9b22-56c1eb153376` | `1` | `65e1c43f-d523-4ee5-9b22-56c1eb153376:attempt-1` | `openai` | `test-model` | `resp-d558f65c-ff30-40ec-aecb-d4d0fd175352` | `illegal` | `true` | `move_not_legal` |
| `65e1c43f-d523-4ee5-9b22-56c1eb153376` | `2` | `65e1c43f-d523-4ee5-9b22-56c1eb153376:attempt-2` | `openai` | `test-model` | `resp-6d8022a3-4621-46eb-bc82-0f8ced1f93a5` | `illegal` | `true` | `move_not_legal` |
| `65e1c43f-d523-4ee5-9b22-56c1eb153376` | `3` | `65e1c43f-d523-4ee5-9b22-56c1eb153376:attempt-3` | `openai` | `test-model` | `resp-4fa26fa7-d12b-448a-82f1-8463a2c4d7dd` | `illegal` | `true` | `retry_exhausted` |

Current repository status for this SHA: authenticated production turn-level provenance artifacts must be attached by independent QA/release operations and remain a completion gate.

## Competitive-play production assessment evidence (required artifact)

- Use authenticated production sessions only (signed-out flows are expected to fail auth for paid inference).
- Run repeated human-vs-AI games with varied openings and forks.
- Record each O turn with matching provenance tuple (`turnId`, `attempt`, `provider`, `model`, `upstreamRequestId`).
- Confirm observed behavior is routed and non-scripted by checking provider/model/request IDs vary according to live routing decisions.
- Preserve game legality: every applied O move must be a member of server-validated legal moves for that turn.

Attach an observed-competitive-play record tied to those same production turn IDs:

| gameId | observedAtUtc | openingSequence | correlatedTurnIds | competitiveBehaviorObserved | reviewer |
| --- | --- | --- | --- | --- | --- |
| `pending-independent-qa-production-assessment` | `pending-independent-qa-production-assessment` | `pending-independent-qa-production-assessment` | `pending-independent-qa-production-assessment` | `pending-independent-qa-production-assessment` | `pending-independent-qa-production-assessment` |

Worker integration observation rows captured during this repair (non-production):

| gameId | observedAtUtc | openingSequence | correlatedTurnIds | competitiveBehaviorObserved | reviewer |
| --- | --- | --- | --- | --- | --- |
| `integration-route-check-2026-12-28-a` | `2026-12-28T18:19:26Z` | `X0` | `9929901c-5358-4350-90d8-6f773298a2d5` | `Malformed outputs were rejected twice, then legal move 4 applied on bounded retry.` | `repair-worker` |
| `integration-route-check-2026-12-28-b` | `2026-12-28T18:19:26Z` | `X0` | `65e1c43f-d523-4ee5-9b22-56c1eb153376` | `Illegal move 0 was rejected on all three attempts; endpoint returned explicit retry_exhausted without placing O.` | `repair-worker` |

Current repository status for this SHA: observed competitive-play production artifacts tied to authenticated production routed turns remain required for independent completion sign-off.

## Governed release linkage evidence (required artifact)

- Persist immutable tested revision SHA from CI.
- Persist production deployment revision SHA.
- Record independent reviewer sign-off that both SHAs match the assessed build.
- Reject completion if browser acceptance, provenance evidence, or competitive-play assessment is missing.

Attach release-linkage evidence as:

| testedSha | deployedProductionSha | ciEvidenceRef | reviewerSignoffRef | status |
| --- | --- | --- | --- | --- |
| `3fcc60d1f7f201238728189da8b32e3544ddedde` | `pending-governed-production-release` | `/trusted/review-findings.txt` (trusted deterministic verification summary and visual review for this head) | `/trusted/review-findings.txt` (independent review verdict `CHANGES_REQUESTED`) | `blocked_pending_authenticated_production_evidence_and_release_signoff` |

Current repository status for this SHA: tested-head verification references are updated to the current reviewed head, and production deployment SHA plus independent release sign-off remain mandatory completion artifacts.
