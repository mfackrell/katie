# Routed AI provenance and competitive-play evidence

## Immutable reference and current status

- Baseline SHA: `ef4fffab39b72c3c90c210b35d774fadc0c71b5c`.
- Current SHA under review: `4b6e2d3cdadd7fb90d341b4db35ac0866402bd1b`.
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

Current repository status for this SHA: no authenticated production turn-level provenance artifact is present in this checkout.

## Competitive-play production assessment evidence (required artifact)

- Use authenticated production sessions only (signed-out flows are expected to fail auth for paid inference).
- Run repeated human-vs-AI games with varied openings and forks.
- Record each O turn with matching provenance tuple (`turnId`, `attempt`, `provider`, `model`, `upstreamRequestId`).
- Confirm observed behavior is routed and non-scripted by checking provider/model/request IDs vary according to live routing decisions.
- Preserve game legality: every applied O move must be a member of server-validated legal moves for that turn.

Attach an observed-competitive-play record tied to those same production turn IDs:

| gameId | observedAtUtc | openingSequence | correlatedTurnIds | competitiveBehaviorObserved | reviewer |
| --- | --- | --- | --- | --- | --- |

Current repository status for this SHA: no observed competitive-play production artifact is present in this checkout.

## Governed release linkage evidence (required artifact)

- Persist immutable tested revision SHA from CI.
- Persist production deployment revision SHA.
- Record independent reviewer sign-off that both SHAs match the assessed build.
- Reject completion if browser acceptance, provenance evidence, or competitive-play assessment is missing.

Attach release-linkage evidence as:

| testedSha | deployedProductionSha | ciEvidenceRef | reviewerSignoffRef | status |
| --- | --- | --- | --- | --- |
| `4b6e2d3cdadd7fb90d341b4db35ac0866402bd1b` | `not_provided_in_this_checkout` | `/trusted/review-findings.txt` (trusted deterministic verification summary) | `/trusted/review-findings.txt` (independent review verdict `CHANGES_REQUESTED`) | `incomplete_missing_production_linkage` |

Current repository status for this SHA: tested-head verification references are present, but deployed-production SHA linkage and sign-off artifact remain missing.
