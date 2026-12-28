# Routed AI provenance and competitive-play evidence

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

## Competitive-play production assessment protocol

- Use authenticated production sessions only (signed-out flows are expected to fail auth for paid inference).
- Run repeated human-vs-AI games with varied openings and forks.
- Record each O turn with matching provenance tuple (`turnId`, `attempt`, `provider`, `model`, `upstreamRequestId`).
- Confirm observed behavior is routed and non-scripted by checking provider/model/request IDs vary according to live routing decisions.
- Preserve game legality: every applied O move must be a member of server-validated legal moves for that turn.

## Governed release linkage requirements

- Persist immutable tested revision SHA from CI.
- Persist production deployment revision SHA.
- Record independent reviewer sign-off that both SHAs match the assessed build.
- Reject completion if browser acceptance, provenance evidence, or competitive-play assessment is missing.
