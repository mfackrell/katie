# Routing capability ratings

The routing matrix uses twelve stable dimensions and integer scores from 1 to 10.
An absent score means **unknown**. It is neither an average grade nor a reason to
exclude a model. Selection judges still determine the requirements of each request.
No model-name, provider, price tier, context-window size or advertised capability is
converted into a quality grade.

## Initial evidence

`config/model-capability-evidence-20261130.json` contains 281 observations covering
76 exact model identifiers from Epoch AI's own evaluations. The initial projection
matches 62 of the 179 active eligible/restricted production registry rows captured
on November 30, 2026. It contains no scores for the remaining rows. This is registry
coverage, not proof of production selection or response quality.

The four initial dimensions use the same benchmark within each column:

| Dimension | Evidence and limits |
|---|---|
| Reasoning depth | [Epoch GPQA Diamond](https://epoch.ai/benchmarks/gpqa-diamond), a graduate science multiple-choice proxy; not all-purpose intelligence. |
| Factual accuracy | [Epoch SimpleQA Verified](https://epoch.ai/benchmarks/simple-qa-verified), factual short answers with anti-abstention prompting; not calibrated truthfulness or live research accuracy. |
| Coding and debugging | [Epoch MirrorCode](https://epoch.ai/benchmarks/mirrorcode), long-horizon program reimplementation with tools; not conversational debugging speed. |
| Mathematical and analytical ability | [Epoch FrontierMath Tiers 1–3 v2](https://epoch.ai/benchmarks/frontiermath-tiers-1-3-v2), research mathematics with Python and a large token budget; not ordinary financial analysis. |

Conversational intelligence, emotional intelligence, contextual continuity,
creativity/humor, instruction following, reliability, response speed and cost
efficiency remain unmeasured. Marketing claims and the mere presence of delivered
text do not establish these qualities. Actual prices remain factual fields.

The fixed conversion is `Math.round(1 + 9 * mean_score)` for benchmark mean scores
between zero and one. There is no candidate-pool normalization, rank assignment,
provider bonus or weighted global score. A saturated benchmark can assign the same
integer to many models; inventing extra precision would not improve evidence.

The latest observed run is used for each exact model and dimension, with the
immutable observation identifier breaking timestamp ties. This is not a best-score
selection. Other admitted runs and configurations remain in registry provenance. GPQA runs
before the documented February 20, 2026 prompt revision and SimpleQA runs before
the August 27, 2026 anti-abstention revision are omitted because the CSV does not
prove that these older observations used the current methodology. Fallback,
custom-tools and explicitly pre-release model identifiers are excluded from base
model attribution. Dated snapshots never transfer to a moving alias merely because
the names look related.

Every populated cell retains its raw score, standard error when supplied, exact
model version, reasoning configuration, observation date, source file and run ID.
Confidence is medium: the evaluator's result is documented, while its generalization
to Katie's actual request and runtime settings is unproven. Judges receive the
benchmark/configuration limitations. A numerical match across different benchmarks
does not establish equivalent capability.

Source: Epoch AI, *Capabilities & benchmarking*, accessed November 30, 2026,
[data and citation](https://epoch.ai/benchmarks/use-this-data).
The official [ZIP](https://epoch.ai/data/benchmark_data.zip) was 2,354,215 bytes with
SHA-256 `efa2f07f1b81e6fd025c56974b13da551ece52bcbbab4dc879435460de5cc5ce`.
This selected factual dataset is reproduced under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); it contains no benchmark
questions or model answer traces.

## Refresh and integrity

The reviewed manifest is compiled once at module initialization. The existing
internal/cron registry endpoint explicitly enables `refreshCapabilityRatings` to
store the precomputed matrix and full provenance in `source_metadata`. Ordinary
provider discovery, `/api/models`, and conversational registry recovery preserve
the previous rating metadata verbatim. They do not materialize or timestamp grades.
The maintenance option is rejected inside a standalone or Orchestrator accounting
context. The initial matrix becomes available after the normal authorized registry
refresh. Conversation requests only read a bounded projection; they do not fetch
benchmarks, infer scores, validate source receipts over the network, or write ratings.

Read-time validation binds every grade to the reviewed exact-model observation,
configuration, confidence and timestamp. Missing, malformed, future-dated or altered
cells become unknown. Historical evidence is not relabeled as newly observed when
the registry refresh runs. Previous manifest provenance is retained when a reviewed
evidence revision replaces it.

Eligibility, provider discovery, supported modalities, financial admission and
price verification remain independent. A benchmark score cannot authorize a model,
reenable a quarantine, verify a price, increase a budget or change the Orchestrator.

## Attributable feedback and measured outcome updates

Katie's existing request-scoped, attributable feedback and delivery observations
remain additional evidence for the judges. A reaction is not a numerical trait
assessment, and a successful delivery is not verified answer correctness. Private
user feedback must never be promoted into a global model grade or shown to another
owner.

`config/model-capability-outcomes.json` is the reviewed update manifest consumed by
the same maintenance refresh. It initially has **zero updates**: existing categorical
reactions, regex-attributed comments and delivery receipts do not supply measured
trait scores. The executable import and projection path is covered by synthetic
fixtures; those fixtures are not production performance evidence.

A maintainer can add a reviewed descriptor using `ReviewedCapabilityOutcome` in
`lib/models/capability-outcomes.ts`. The descriptor identifies the exact owner,
actor, conversation, completed request, provider, requested and resolved model,
response attempt, observed time, task scope and dimension. It includes SHA-256
digests of the response text, frozen prepared request and saved provider checkpoint,
plus the measured source below. The manifest stores pointers and hashes, not private
answer or feedback bodies. Reviewers must check the rubric-to-dimension mapping
and task description against the actual source before releasing a manifest update.
The HTTP endpoint does not accept caller-provided descriptors or grades.

Two source types are supported:

- **Explicit numeric user feedback.** A durable next-turn user message must consist
  of the exact dimension label and a score from 1–10, for example the format
  `Factual accuracy: N/10`, where `N` is the user's actual integer score. Maintenance
  verifies the actual message hash, actor, chat and immediate preceding assistant
  message, then retains the user's number. It does not infer grades from sentiment,
  reactions, paraphrases or text quoted as an example.
- **Measured task-review checks.** The existing completed `chat_requests.review_audit`
  must contain the reviewed source digest, a validated contract, identified reviewer,
  and check outcomes bound to the exact final answer hash. Maintenance resolves
  the selected rubric check IDs and reproduces their actual passed/total count;
  the score is `Math.round(1 + 9 * passed / total)`. This is explicitly labeled an
  internal evaluator result, with selection bias and unverified generalization.
  It is not independent proof that a fact is true or a task succeeded externally.

Both paths independently load the existing workflow and attempt using
`standalone_load_workflow` and `standalone_lookup_attempt`, and read the bound
completed chat request. They require completed workflow attribution, a settled
exact-model provider receipt, unchanged runtime configuration and a provider
response that exactly equals the saved final answer. No new schema, service,
inference call or accounting permission is introduced. The initial importer supports
complete non-streaming text receipts; streaming, transformed or concatenated
responses are deliberately left unknown until an exact receipt binding is supported.

Accepted observations and rejected selector IDs remain in registry
`source_metadata.capability_rating_outcomes`; superseded or removed evidence is
retained in `capability_rating_outcome_history`. Missing, inconsistent or unavailable
source records do not produce a new rating. Read-time checks bind persisted grades
to the reviewed descriptor, measurement, source hash and timestamp.

The routing projection exposes a private grade only when the actual authenticated
standalone accounting scope matches its owner, actor and conversation, and never
for the request being rated. No-scope and Orchestrator reads receive only public
benchmark data. Private identifiers, raw responses, feedback text and receipt hashes
stay outside routing prompts. Scoped scores are separate `scoped_ratings`; public
benchmark cells are retained. The shared source definition states the task, rubric,
single-observation count, low confidence and limitations. The existing judges decide
whether that task is relevant to the new request. A later observation updates only
the corresponding scoped dimension using the latest timestamp, never the best score.

Updated public benchmark results continue to enter through a reviewed benchmark
manifest revision and the same authorized maintenance refresh.
