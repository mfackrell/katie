# Parallel long-term memory selection

Long-term memory is shared by every chat of an actor and grows without limit. Sending all of it with every message
spends most of the prompt on subjects the message is not about. This step chooses which saved memories appear in one
prompt. It never changes what is stored.

## Flow

1. The route reads one snapshot of the chat (`routing-context-state:v2`) and starts the routing judges, as before. The
   judges receive exactly the context they received before this change.
2. At the same moment `startMemorySelection` asks an inexpensive control-plane model which optional memories bear on
   the message, given the recent conversation, the rolling summary, the active project and attached file names.
3. Reference documents, reactions and pending history load in parallel, as before.
4. After routing has produced its decision, the route settles the selection and swaps the full long-term block in the
   persona for the reduced one. The selected answering model then runs.

The code is `lib/memory/select-long-term-memory.ts` (inventory, tiers, selector, settling) and
`lib/memory/memory-recall.ts` (the prompt's memories, and recall).

## Tiers

- **Core**, always present in full: preferences, constraints, goals, behavioral patterns, corrections, explicitly saved
  memories, identity and residence. The separate authoritative corrections block is unchanged and still precedes everything.
- **Contextual**: chosen by the selector, plus up to a few memories about a name (person, place, company) the message mentions.
- **Inactive**: not in the prompt in full. Their topic keys are listed, so the model knows they exist and does not claim
  something was forgotten. Nothing is deleted or rewritten.

Shown entries keep the exact text, source, category and confidence labels they have in the full block.

## Getting more memory while answering

The answering model may reply with one internal line, `KATIE_MEMORY_RECALL: {"ids":[...],"all":false}`. The provider
wrapper withholds that line from the stream, adds the requested memories and asks the same model again. A request that
is malformed or cannot be resolved, and any second request, supplies the whole memory, after which there is nothing left
to ask for. Helpers and fallback models continue with everything recalled so far and can recall too. Required reviews
always check an answer against the whole memory.

## When the full memory is used

| Reason in the log | Meaning |
| --- | --- |
| `selector_late` | The selection was not ready 1.5 seconds after routing finished |
| `selector_failed`, `selector_output_invalid`, `selector_unknown_id` | Both selector models failed or returned something unusable |
| `selector_uncertain` | The selector could not tell what the message refers to |
| `all_memory_requested` | The user asked broadly what is remembered |
| `user_record_needed` | The reply presents, proves or assesses the user's own record (applications, resumes, proposals, postings) |
| `selector_unavailable`, `inventory_small` | No selector provider, or too little optional memory to be worth selecting |
| `saved_request_without_selection` | A request saved before this existed is being resumed |

Full memory is also used for image generation, video, self-inspection, manually chosen models, managed agents and any
memory whose stored shape cannot be split without losing a field.

A selection in force is saved as the `memory-selection:v1` checkpoint. A resumed request follows its saved decision
whatever the mode is now, so it rebuilds the identical prompt.

## Control and rollback

`KATIE_MEMORY_SELECTION` is `on`, `shadow` or `off`. `shadow` runs and logs the selection without changing any prompt;
`off`, and any value that is not recognized, skips it entirely. Changing it takes effect with the next production deployment, and requests already in progress
finish as they started. This is the preferred rollback. Stored memory needs no rollback because it is never written.

The fastest rollback is promoting an earlier deployment. Prefer the one of #1323 (measuring only, commit 9e895b2): it
already understands saved selections and recall lines. On a deployment from before the feature, a request interrupted
midway and resumed there may fail or show an internal recall line.

## Observing it

`[MemorySelection] settled` logs, without any memory content: mode, whether it applied, the reason, selector and its
time, how long the answer waited, and the sizes of the full and reduced blocks. `[MemorySelection] recall` logs each
recall. Selector calls appear in the usage ledger as `memory-selection`.

## Measured before switching on (2026-12-22)

Paired runs in production, same conversation, same answering model, full against selected memory. The scenarios used the
owner's real memory in an isolated evaluation actor and are not stored in this repository.

- **Answers:** with the released configuration a blind model from another provider preferred the reply written with
  selected memory in 8 of 13 comparisons and the one with full memory in 3; 2 were ties. Mean scores out of 5, full then
  selected: accuracy 4.4 and 4.6, recall 4.7 and 4.7, relevance 4.4 and 4.8, continuity 4.2 and 4.8. The sample is small.
- **Prompt size:** 43% fewer input tokens per reply at 199 saved memories (about 42,000 to 24,000 with
  `claude-sonnet-5-5`). With 929 saved memories one answer went from 207,491 to 18,705, and both were correct (measured
  before patterns and goals became core, which adds about 2,000).
- **Finding what matters:** each scenario's essential memories were marked beforehand. The released wording found 128 of
  135 over three repeats, before patterns and goals became core. `claude-haiku-5-5` missed fewer than
  `gemini-2.5-flash`, which stays as the second choice.
- **Hidden on purpose:** with every contextual memory withheld, both answering models used recall and answered correctly
  in 4 of 4 runs.
- **Writing from the user's record:** in the first round both application answers were better with full memory, because
  the selector left out evidence it could not know was the strongest. These requests now always receive everything; the
  released wording recognized them in 21 of 21 runs.
- **Time:** selection took 3 to 5 seconds beside routing decisions of about 12 seconds. Median answer time was 6.2
  seconds with full and 5.4 with selected memory; most of a reply's time is routing and writing, not reading.
