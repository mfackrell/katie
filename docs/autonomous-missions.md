# Autonomous missions

Missions extend existing managed agents rather than creating another identity system. On `/agents`, select a saved team, describe an outcome, save its immutable snapshot, then explicitly start it. The existing production Vercel cron invokes `/api/internal/missions/run` every minute with the existing CRON_SECRET. Browser polling only reads state; closing the page does not stop execution. Cron timing is approximate, not a completion SLA.

Supabase stores the mission, assignments, dependencies, results, call reservations, usage and development links. One dispatcher invocation claims at most three assignments; concurrent invocations serialize admission in SQL and cannot claim the same assignment twice. Individual calls have a 90-second SDK timeout with no inference retries; one route has a 240-second hard lifetime. Six-minute leases exceed that lifetime. New scheduled invocations recover abandoned work at most once, with a new fencing token. Late workers cannot checkpoint or reserve new calls. Completed assignments remain checkpoints; a provider call interrupted before checkpointing may be billed and repeated within the retained allowance. This is not an exactly-once billing guarantee.

The coordinator uses GPT-5 Mini to propose one or two useful worker assignments, dependency ordering and a deliverable. Server validation restricts it to the saved team and supported capabilities. Final synthesis and independent review are added by the server. At most six non-planner assignments, twelve provider calls and one substantive revision are admitted. SQL also respects the smaller saved/current agent concurrency limit and active existing agent tasks. Native live web search requires the saved research permission and returns actual provider citation records. Analysis has a typed deterministic arithmetic tool: no eval, shell, arbitrary code or production access. Other workers receive only explicit mission inputs and saved mission evidence, not arbitrary actor histories or attachment stores. General-purpose sandbox execution and additional integrations are future capabilities.

The model adapter reuses the existing OpenAI credential and installed SDK, with explicit output limits and no automatic continuation. The ordinary chat provider adapters remain unchanged. Routine work uses GPT-5 Mini; review uses a separate GPT-5.4 context. Mission review reuses Katie's existing independent-assessment and answer-review instructions, source-linked assessment validator, acceptance IDs and answer-review validator. It first establishes criteria without the draft, then evaluates the explicit current candidate and supporting evidence. Missing checks, contradictory approvals and incomplete output block acceptance. A substantive revise verdict creates one revision assignment and a fresh review. A second rejection or essential missing fact blocks with retained findings. Unlike synchronous chat review, missions checkpoint between worker assignments and do not run the synchronous contract-repair loop inside one request.

Before inference, the existing OpenAI client counts the complete request input through `/responses/input_tokens`, including tools and output schemas, with a 15-second timeout and no automatic retries. Reservations add 256 tokens of margin, maximum output (including reasoning), and native search headroom. If counting is unavailable or invalid, conservative UTF-8 byte accounting remains the fallback. The 60,000-token allowance is unchanged. Actual provider tokens are recorded separately. Successful calls settle their reservation to measured usage and release unused headroom exactly once; uncertain calls retain their reservation. Dispatch stops when calls, token reservations or mission time are exhausted. Search and provider-internal metering may differ from estimates. The initial UI estimate of approximately $1–$2 excludes hosting, assumes the configured model prices checked on 2026-10-16, and is not a guaranteed billing cap. Model rates: GPT-5 Mini $0.25/$2 input/output per million tokens; GPT-5.4 $2.50/$15. Search fees are additional. The GitHub coding workflow has its own model usage, execution-time and retry limits, outside the coordinator/worker allowance and estimate. The coding approval UI explicitly identifies these separate charges. Existing API key and provider account limits remain authoritative.

Development assignments require saved development permission and a connected repository. The objective, assignment and relevant dependency evidence are frozen into a server-owned coding input and shown in full for explicit owner approval before any GitHub write. A SQL bridge binds that approval to an existing agent task with the same UUID, exact approved input bytes, agent version/configuration and repository. Oversized evidence packages block instead of silently truncating source information. Changed agent definitions block rather than silently changing the approved work. The existing owner-authenticated dispatch claim/marker, ambiguous-acceptance reconciliation, independent GitHub tests/review/repair and trusted completion receipt are reused. Missions only accept a verified draft-ready receipt; they never merge or deploy. External workflow checks run on later cron invocations without occupying a model worker while waiting. A stopped mission does not cancel an already accepted GitHub workflow or guarantee cancellation of a provider operation already in flight.

All three new tables enable RLS, explicitly revoke inherited public/anon/authenticated/service_role grants, and grant only necessary service-role reads/inserts/updates. New functions are SECURITY INVOKER with fixed search_path and explicit service-only execution. The existing private single-owner Vercel Authentication boundary protects the UI and user-facing APIs. Do not expose the deployment publicly without adding application-level owner authorization.

Release acceptance requires real scheduled execution with the browser closed, saved worker handoffs, recovery after an abandoned worker lease, a reviewed live research/analysis deliverable and a separate approved draft-only coding mission. Fixture and SQL tests alone do not establish those outcomes. Keep the feature in pilot status until the actual mission evidence is recorded. No deployment or live acceptance is claimed by this document.

Live-pilot hardening: planning and research use GPT-5 Mini; deterministic-calculation orchestration, composition, revision and independent review use GPT-5.4 in fresh contexts. Their existing call/token limits remain unchanged. Qualitative analysis can finish without inventing arithmetic; calculation tools remain available when needed. Dependent arithmetic keeps its tool available for at most three tool turns, eight total arithmetic operations and four model turns, inside a 180-second local deadline and the unchanged shared allowance. Short raw tool-argument continuations cannot count as finished analysis. An explicit limit directly attached to the primary imperative deliverable (for example, “Deliver a recommendation of no more than N words”) is counted over the whole candidate and cannot be bypassed by a model approval. Section-specific limits and other natural-language constraints still depend on independent review.

Verified coding handoffs include the observed open draft PR, head SHA and branch, complete changed-file list (up to thirty files), up to 12 KB of whole patches with explicit omissions, and selected build-log validation excerpts. These read-only observations supplement the trusted completion receipt; they do not authorize a merge or replace independent workflow tests/review. A passed final review replaces stale waiting-for-receipt progress text with a completed summary.

Commit identity: the existing workflow records the exact test/retest and review/final-review checkout SHAs in its completion receipt and cannot report READY if those SHAs differ. Draft verification requires that tested/reviewed SHA, reads the diff between immutable base/head SHAs, and checks the PR head remains unchanged after collection. Legacy unrepaired receipts are bound through both native checkout logs. Legacy repaired receipts without a recorded retest SHA require revalidation with the updated workflow.

### Read-only inspection

`repository_review` is separate from `development`. It reads only a saved connected
repository at one immutable commit, selects bounded regular source blobs from its
manifest, redacts credential patterns, and records exact source lines and existing
same-commit CI results. It cannot execute commands, modify files, create issues or
PRs, or deploy. Explicitly read-only legacy audit assignments use this adapter too;
ordinary development assignments retain their approval gate. Incomplete manifests,
source excerpts and unavailable CI records remain visible coverage limitations.
The list of files it chooses from shows the directories with the names of their files.
When they do not all fit, the ones closest to the assignment are kept, the others are
counted, and a file that is left out can still be chosen.
`docs/developer-orchestrator/general-delivery.md` ("A plan is written against the
repository") describes the selection, which the specification of a project uses as well.

Executive operational audits receive bounded saved execution traces only from
missions delegated by the same actor in the same conversation. They do not receive
arbitrary database queries, other conversation content, or provider credentials.

Explicit provider HTTP rejections before inference settle their reservation at
zero tokens. Timeouts, transport failures, incomplete responses and ambiguous
errors retain their original conservative holds. Call-attempt ceilings and actual
usage are never reset. Autonomous routing also excludes models whose required API
transport is unavailable; provider-specific requests retain supported defaults.

Executive delegated and factory-acceptance missions use the existing hard maximum
of 120,000 tokens and 20 model calls. This bounded profile covers routing inference,
provider fallbacks, specialist work, composition, and a substantive revision with
both independent reviews. The registry ranks models only within a current provider
model inventory; historical registry entries cannot establish account access.
Provider-specific tool options are serialized by the native adapter. Truncated
outputs may try another eligible model within the same ledger and execution window.
Commissioned synthesis waits for completed independent source reviews and receives
their complete reports through durable, conversation-scoped mission references.

Source-bound synthesis partitions complete reports into at most three lossless
JSON-encoded evidence groups of at most 18,000 characters each. Saved workers read
all groups; digests stay bounded. Each independent review verifies the candidate
against every original group in separate lease-free continuations, then performs
the normal draft-blind assessment and full review. Saved group receipts are bound
to the exact candidate and source hash; revision rechecks every group. Failed
source checks force revision even if the overall model approves. Oversized source
sets are rejected before mission execution and remain intact for staged analysis.
Only objectives explicitly requesting synthesis of source work inherit those
source dependencies; unrelated commissioned work remains independently runnable.
