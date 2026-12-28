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
| `479001d0-baec-43e0-88a6-24fbdd1496eb` | `1` | `479001d0-baec-43e0-88a6-24fbdd1496eb:attempt-1` | `openai` | `test-model` | `resp-f544231f-69d1-4a66-ac9f-d0da36043361` | `malformed` | `true` | `malformed_json` |
| `479001d0-baec-43e0-88a6-24fbdd1496eb` | `2` | `479001d0-baec-43e0-88a6-24fbdd1496eb:attempt-2` | `openai` | `test-model` | `resp-0dd9db20-819a-47c9-ad49-62f7a0c9d49a` | `malformed` | `true` | `schema_invalid_move` |
| `479001d0-baec-43e0-88a6-24fbdd1496eb` | `3` | `479001d0-baec-43e0-88a6-24fbdd1496eb:attempt-3` | `openai` | `test-model` | `resp-678f636d-d2ef-4fa2-b000-7045de250b88` | `valid` | `false` | `move=4` |
| `d30d588f-c93a-4bb2-b16a-8c76eee959e1` | `1` | `d30d588f-c93a-4bb2-b16a-8c76eee959e1:attempt-1` | `openai` | `test-model` | `resp-fd508717-000b-4a18-b42e-a30f25b2c70b` | `illegal` | `true` | `move_not_legal` |
| `d30d588f-c93a-4bb2-b16a-8c76eee959e1` | `2` | `d30d588f-c93a-4bb2-b16a-8c76eee959e1:attempt-2` | `openai` | `test-model` | `resp-766b6911-e279-47d2-9d32-ceeedba21bb7` | `illegal` | `true` | `move_not_legal` |
| `d30d588f-c93a-4bb2-b16a-8c76eee959e1` | `3` | `d30d588f-c93a-4bb2-b16a-8c76eee959e1:attempt-3` | `openai` | `test-model` | `resp-1776079a-1aa9-49ed-83aa-34e0df3abcc3` | `illegal` | `true` | `retry_exhausted` |
| `09e0bb02-facc-4971-b3ff-634fe195a440` | `1` | `09e0bb02-facc-4971-b3ff-634fe195a440:attempt-1` | `openai` | `test-model` | `null` | `provider_failure` | `true` | `provider_empty_response` |
| `09e0bb02-facc-4971-b3ff-634fe195a440` | `2` | `09e0bb02-facc-4971-b3ff-634fe195a440:attempt-2` | `openai` | `test-model` | `resp-1ff8826e-0c70-4547-80ed-0f200f6befc0` | `valid` | `false` | `move=2` |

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
| `integration-route-check-2026-12-28-a` | `2026-12-28T18:21:47Z` | `X0` | `479001d0-baec-43e0-88a6-24fbdd1496eb` | `Malformed outputs were rejected twice, then legal move 4 applied on bounded retry.` | `repair-worker` |
| `integration-route-check-2026-12-28-b` | `2026-12-28T18:21:47Z` | `X0` | `d30d588f-c93a-4bb2-b16a-8c76eee959e1` | `Illegal move 0 was rejected on all three attempts; endpoint returned explicit retry_exhausted without placing O.` | `repair-worker` |
| `integration-route-check-2026-12-28-c` | `2026-12-28T18:21:47Z` | `X0` | `09e0bb02-facc-4971-b3ff-634fe195a440` | `Retryable provider failure was recorded first, then bounded retry succeeded with legal move 2.` | `repair-worker` |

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
