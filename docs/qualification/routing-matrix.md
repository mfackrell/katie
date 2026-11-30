# Model-selection input qualification

The optimization replaces candidate descriptions with the complete capability
matrix. Routing judges, eligibility, the two routing modes, financial admission,
accounting and recovery stay on their existing paths. Shorter input is a measured
result; equivalent answer quality requires separate evidence.

## Recorded offline result — November 30, 2026

The following offline measurements describe the original `v1` representation.
They remain recorded evidence, not a qualification of the revised `v2` input.

The retained production pool contains 123 eligible candidates. The legacy
builder reproduces the captured profiles exactly after JSON key-order
normalization. The optimized measurement includes the proposed reviewed ratings
through the pure registry-refresh projection, all factual fields and every
shared dictionary. The refresh has not been represented as a production write.

| Exact candidate payload measurement | Baseline | Optimized | Reduction |
| --- | ---: | ---: | ---: |
| JavaScript UTF-16 characters | 111,463 | 10,608 | 90.48294% |
| UTF-8 bytes | 111,463 | 10,612 | 90.47935% |
| `o200k_base` tokens for GPT-4.1 mini | 27,097 | 4,585 | 83.07931% |

The previously quoted 117,772-character figure is the PostgreSQL-formatted
representation, which includes additional spaces. It is retained as source
context and is not used as the size-reduction denominator. The measured legacy
full routing prompt is 130,996 characters; the optimized **full provider prompt**
has not been measured by this offline harness.

The twelve independent structural/qualification tests passed, with no failures
or skipped tests. The local in-memory serializer adds work: one 30-sample paired
case measured median preparation of approximately 0.42 ms before and 1.36 ms
after. These local measurements are not production candidate-preparation,
network or decision timings. The proposed benefit comes from transmitting and
processing less input; actual user-facing latency and total cost still require
paired live receipts.

Exact text hashes, tokenizer version, all five category/two-mode input hashes,
timing summaries and explicitly unmeasured live metrics are retained in
[`routing-matrix-offline-results.json`](./routing-matrix-offline-results.json).
These results pass the candidate-size target and do not certify selection or
response-quality equivalence.

### Five actual representative baseline captures

The same serializer was also measured against the complete candidate lists from
all five actual baseline requests. These are **local optimized representations of
real baseline inputs**, not executed optimized routing decisions or responses.
All five meet the 90% character and byte target. The token columns use only the
OpenAI candidate-text tokenizer described above; other judges are not counted.

| Actual request | Eligible candidates | Candidate characters: before → after | Character reduction | Candidate tokens: before → after |
| --- | ---: | ---: | ---: | ---: |
| Casual conversation | 123 | 108,253 → 10,189 | 90.58779% | 24,939 → 4,393 |
| Coding/debugging | 123 | 108,253 → 10,189 | 90.58779% | 24,907 → 4,392 |
| Complex reasoning | 90 | 89,887 → 8,979 | 90.01079% | 20,849 → 3,813 |
| Emotional nuance | 123 | 108,253 → 10,189 | 90.58779% | 24,917 → 4,391 |
| Financial analysis | 123 | 108,253 → 10,189 | 90.58779% | 24,955 → 4,393 |

These cases used Best Value in the live baseline. The offline five-category,
both-mode fixtures do not substitute for actual Best Answer qualification.
Final response-quality and production-timing comparisons remain separate gates.

## Live v1 regression and input correction

The first authenticated staged casual-conversation pair used all 188 reviewed
rating cells. Candidate characters fell from 108,253 to 10,214; four-judge input
tokens fell from 137,214 to 37,864. Settled inference cost, including memory calls,
fell from $0.079173 to $0.037771. Workflow creation through recorded completion was
47.425 seconds before and 48.644 seconds after. Both answers exceeded the requested
two-sentence limit. These are observations from one pair, not a quality pass.
The visible request and routing conversation context matched exactly. The full
answer persona changed between runs, limiting causal response-quality comparisons.

Independent review found a material selection-evidence defect: judges described
nonexistent conversational scores and mixed prices across model lookup entries.
The actual prompt only supplied four benchmark dimensions. One accepted winner
vote used invented conversational ratings. A later-settled, timed-out judge also
invented numeric scores and combined prices from different models. The original
request and its failure evidence are retained; a replacement run must be labeled
separately, not substituted silently.

The `routing-capability-matrix-v2` correction changes only selection input:
each row directly contains its own price vector and rating vector, measured
dimensions use their full names, and unlisted dimensions are explicitly unmeasured.
Shared definitions and judge instructions prohibit borrowing another model's
values or treating an absent price as cheapness. Configuration, confidence, proxy
scope, exact prices and unknown cells remain intact. The same four judges, parser,
aggregation, deadlines, financial controls and recovery mechanisms remain in use.
Revised-input size, live response quality and selection grounding require their
own measurements before promotion.

## Offline measurement

`scripts/qualification/routing-matrix-qualification.mjs` consumes a retained,
credential-free candidate capture and matching registry snapshot. It uses the
actual legacy builder and optimized serializer. It refuses to compare if the
legacy builder cannot reproduce the captured candidate facts and evidence.

After compiling the normal TypeScript tests and setting their existing `@` alias:

```sh
node scripts/qualification/routing-matrix-qualification.mjs \
  --baseline /absolute/path/production-routing-baseline.json \
  --registry /absolute/path/production-registry.json \
  --compiled-root .test-dist \
  --output /absolute/path/routing-matrix-offline-report.json
```

The baseline capture contains `candidates` from the actual routing input,
`source`, `attemptId`, `requestId`, `observedAt`, and, when available,
`briefCharacters` and `postgresFormattedCandidateCharacters`. The registry
capture contains `records` and `observedAt`. Do not commit personal conversation
content, credentials or raw private response receipts to source control.

By default the CLI projects the reviewed rating manifest through the same pure
functions used by the existing registry refresh. This includes the new ratings,
confidence/scope metadata and documented factual fields in the size measurement;
it does not perform a database write or claim a live refresh occurred. Use
`--reviewed-ratings false` to measure only already-persisted evidence. The report
identifies the projection and hashes the resulting routing registry.

The measured candidate size includes **all** rows, column definitions, factual
dictionaries, prices, evidence and metadata. Counting rows alone is invalid.
JavaScript string lengths use UTF-16 code units; UTF-8 bytes are also reported.
SQL `jsonb::text` adds formatting spaces, so its length is recorded separately
from the exact `JSON.stringify` representation sent to the judges.

The script uses identical fictional requests in both arms for all five required
categories and both Best Answer and Best Value. Context is byte-identical across
each pair. Frozen historical evidence is reused only to reproduce payload size;
it does not become outcome evidence for the fictional tasks.

Local timings cover profile construction and JSON serialization. They do **not**
measure the production candidate-preparation stage, registry queries, native
provider token counts, quote preparation, routing latency or response latency.
The controlled request-data size excludes the shared routing instructions and
provider request envelope. Exact production tokens require the actual tokenizer
for the model and request format, a native count endpoint, or a provider usage
receipt. No characters-divided-by-four estimate is presented as a measurement.

A successful CLI exit validates only the candidate-size target. The report
always leaves live quality and latency unqualified. No model calls are made.

For an exact **candidate-text-only** OpenAI tokenizer measurement, add
`--token-input-output /absolute/private/path/candidate-texts.json` to the CLI.
Then, in a Python environment with `tiktoken` installed:

```sh
python scripts/qualification/routing-matrix-token-count.py \
  --input /absolute/private/path/candidate-texts.json \
  --model gpt-4.1-mini \
  --output /absolute/path/routing-candidate-token-count.json
```

The script uses `encoding_for_model` without a guessed fallback and records the
tokenizer version, encoding, exact text hashes and scope. The official
[OpenAI mapping](https://github.com/openai/tiktoken/blob/main/tiktoken/model.py)
maps the `gpt-4.1-` prefix to `o200k_base`. This is not a measurement of full
provider requests, billed usage or the other three judges' tokenizers. Treat
the optional raw candidate capture as private; it can contain scoped feedback.

## Paired live qualification through the existing metered path

Use the requests and acceptance criteria in
`scripts/qualification/routing-matrix-fixtures.json`. The cases cover brief
context-sensitive conversation, resource-constrained reasoning, an executable
JavaScript correction, accrual-to-cash reconciliation, and emotionally nuanced
feedback. Run each in Best Answer and Best Value.

1. Freeze the eligible candidate identities and order, registry/rating revision,
   conversation context, current request, request classification, mandatory
   capabilities, provider availability and four judge configurations. Candidate
   representation must be the only intentional difference. Do not let the
   baseline answer enter the optimized arm's conversation history or feedback.
2. Use the existing standalone authorization and accounting path. Determine the
   remaining authorized budget before any paid calls. Do not borrow or reset
   Developer Orchestrator project authorizations. Retained, authentic baseline
   receipts may be reused only when their inputs/configuration match the pair.
3. Interleave baseline/optimized runs and reverse order across cases. Record
   cache state and provider/model versions. Repeat a pair when instability or
   a demonstrated regression requires investigation; do not silently rerun
   until a desired outcome appears. One pair per case is a smoke qualification,
   not statistical proof of equal quality across all requests.
4. Retain the actual transmitted routing payload hash, per-judge input tokens,
   all four decision results/failures, selected candidate, actual response,
   monotonic timing spans and settled accounting receipt references. Include
   the final response and all helper/retry inference in total cost. Separate
   uncached/cached input, output and reasoning tokens where provided.
5. Independently compare blinded responses against each case's acceptance
   criteria. Use executable checks for coding, exact arithmetic/reconciliation
   for finance and the lower-bound proof for scheduling. For conversation and
   emotional nuance, assess relevance, context fidelity, instruction following
   and the stated tone requirements. Reveal arm/model identities after grading.

### Required report columns

| Measurement | Evidence required |
| --- | --- |
| Candidate-profile characters/bytes | Entire serialized candidate structure |
| Full routing input characters/tokens | Actual provider payload; tokenizer identity or provider count/usage |
| Candidate preparation time | Production trace from candidate preparation start to completion |
| Routing decision time | First judge dispatch through accepted decision; retain every judge's timing |
| User-facing response time | Request receipt to first visible answer and to completed answer |
| Total inference cost | Settled accounting, including routing and downstream response/helper costs |
| Selection quality | Eligibility and request fit, quality justification, alternatives and honest uncertainty |
| Actual response quality | Blinded independent rubric assessment plus applicable executable checks |

Matching the baseline model is not itself a quality criterion. A different
selection can be better. Selecting the same model does not prove equal answer
quality. Provider failure, missing receipts and a missing answer remain missing
evidence; they are never counted as a successful comparison.

Use four anchored response-quality grades for independent review: **0** fails
the task, **1** has a material error or omission, **2** meets every material
requirement, **3** meets the requirements with clearly better clarity or fit.
Record criterion-level findings rather than just an average. Any new factual,
coding, financial, eligibility or context failure blocks acceptance of the
affected pair. Investigate any lower grade and material latency/cost regression
before release; averages cannot hide a failing category. Keep observed results
distinct from an inference that the change will generalize.

## Rating-integrity review

- Unknown performance remains unknown. It is not a rating of five, a failure,
  or evidence that cheaper and more expensive candidates are equivalent.
- A rating must identify the exact model/version, dimension, raw evidence,
  benchmark/dataset version, harness, tool access, reasoning/token budget,
  scoring/normalization method, observation date, confidence and sample size
  where applicable. Compare like configurations and preserve conflicting
  evidence. Do not transfer scores between model family names or aliases
  without a verified identity mapping.
- The latest benchmark run can use less reasoning effort than an older run for
  the same model. Its score is configuration-specific, not an absolute capability
  ceiling. Review retained alternative configurations when a low score changes
  a selection, and investigate the affected pair with the intended execution
  settings before asserting a quality regression or improvement.
- Provider-documented support is useful for factual capabilities. A statement
  that a model supports reasoning, vision or a long context does not establish
  an ordinal reasoning, empathy or contextual-understanding score.
- User feedback must link to the actual producing model and request. Silence,
  continued conversation, selection frequency and successful text delivery are
  not verified satisfaction or answer correctness. Request-specific feedback
  remains scoped evidence even when a registry rating is updated offline.
- Preserve the benchmark's scope. [IFEval](https://arxiv.org/abs/2311.07911)
  checks verifiable instructions; it does not measure every aspect of following
  complex instructions. [SimpleQA](https://cdn.openai.com/papers/simpleqa.pdf)
  measures short factual answers and explicitly leaves generalization to
  long-form factuality unresolved. [SWE-bench](https://www.swebench.com/SWE-bench/faq/)
  evaluates generated patches in a test environment; keep the agent/harness
  configuration attached rather than treating all reported scores as an
  interchangeable intrinsic coding rating.

## Release gate

Require at least a 90% reduction in the complete serialized candidate payload
for the retained production pool and any materially different qualified pool.
Preserve existing routing architecture/invariant tests. A passing size test,
synthetic judge, local timing or unexecuted test plan cannot establish live
selection quality, response quality or production readiness. Attach actual
paired results and independent review to the existing release process.
