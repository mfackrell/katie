# General delivery: one owner decision, verification, release

This page describes the mechanisms that let the Developer Orchestrator carry an
ordinary development project from its current state to a verified production
release after one owner decision. Nothing here names a project, task, mission,
amount or duration: every number comes from the project's own records, from the
models actually assigned, or from a named policy value.

It supersedes the parts of `docs/lifecycle-owner-authorization.md` and
`docs/lifecycle-capacity-forecast.md` that describe one-hour proposals, per-stage
re-approval and a fixed remaining-work estimate. The security properties those
pages describe (authenticated owner, exact proposal, no client-supplied
amounts, fail closed) are unchanged.

## 1. The delivery plan (estimator)

- `scripts/benchmark/delivery-plan.mjs` computes the remaining work of a task
  from its own state: stages still to run (native coding run, completion,
  management turns, assessment, release), what was already consumed, the
  contract's scenarios and profiles, and the history of earlier runs.
- Each stage is priced at the model actually assigned to it, at the freshest
  verified price. Where several models are eligible for a stage the dearest
  eligible one is used, so the authorization cannot be exceeded by routing.
- Contingency is explicit and stated per stage (`config/delivery-policy.json`:
  repair rounds, management turns, percentages). The policy file documents each
  value. Platform bounds that no policy file may exceed live in SQL
  (`developer_delivery_platform()`).
- What was observed raises the cap of a coding phase and never lowers it below
  the policy's prior for its scope. A run that ended after a few calls shows what
  it used, not what the work needs. When the cap followed the observation alone,
  one run that wrote nothing gave the next one a fifth of the room, and that one
  could not write anything either. The same holds for the seconds of a call, from
  which the number of runs follows.
- A plan carries the digest of the policy that sized it. Under the owner's
  standing authorization the next run always gets the caps of the policy the
  server runs: a decided plan of another policy is not continued and a waiting
  proposal of another policy is not committed, a new one is made and decided in
  the same pass (`sizedByAnotherPolicy`, lib/projects/delivery-upkeep.ts). Where
  the owner decides, the owner's decision and the owner's proposal stand.
- The plan states two different amounts and they must not be confused:
  the **maximum authorized exposure** (what every ledger is raised to cover,
  the worst case) and the **expected cost** (what the remaining work is
  expected to really cost at observed token use).

## 2. One live proposal, valid for days

- The server prepares the proposal by itself (`maintainDeliveryAuthorizations`
  in the per-minute project batch); the owner does not have to trigger it.
- Exactly one proposal per task is live; preparing a new one supersedes the
  previous one (`benchmark_lifecycle_live`). Validity comes from the policy
  (`proposal.validitySeconds`) and is bounded by the platform to between
  72 hours and 30 days.
- Before the plan is sized, exceptions that later events have overtaken are
  closed (section 6), so stale exceptions do not inflate management work.
- The live proposal is announced once in the project's own conversation
  (`lib/projects/proposal-announcement.ts`, through `project_publish`, recorded
  as `lifecycle_owner_approval_announced`). A stored proposal alone is invisible:
  the dialog opens in that conversation, and without the announcement nothing
  tells the owner that a decision is waiting. A replacement proposal is
  announced in its turn; a failed announcement is a typed impediment and is
  retried with the usual delay.
- The owner dialog (`components/lifecycle-owner-approval.tsx`) shows the
  maximum authorized exposure, the expected cost, the number of runs, the
  delivery window, any change to the organization ceiling, the expiry, and that
  the authorization covers the work through release and live verification.

### Standing authorization

An owner may decide once that delivery plans never wait for them. The record is
a row in `developer_standing_authorizations` (written by a migration, read-only
for the server, revocable with `developer_standing_revoke`).

- A row that names a project covers that project. A row without a project
  covers every project of that owner created after the row, so a general
  authorization never restarts a project that already existed.
- For a covered project the upkeep does not announce the live proposal. It
  commits it at once (`lib/projects/standing-authorization.ts`): it reads the
  authenticated checkpoint and ledger state, compares them with the proposal
  exactly as the owner route does, requires the qualified release, and calls
  `developer_standing_decide`. That function refuses unless a standing
  authorization covers the project and then calls the ordinary decision
  (`benchmark_lifecycle_decide`), so every check of section 3 applies unchanged.
  The commit is recorded as `lifecycle_standing_authorization_applied` with the
  authorization, the proposal and its maximum and expected cost.
- A proposal that no longer matches the authenticated state is rebuilt and the
  new one is decided on the next pass. Any other refusal is a typed impediment
  with the usual retry delay.
- Usage is metered, reserved, settled and recorded as before. The plan still
  bounds each delivery; a new plan follows when one is used up. What ends is
  the waiting.
- A proposal the owner already decided is never decided again; an owner's
  rejection stays final.

### A new project on the standing authorization

The first decisions of a new project are made on the same standing
authorization, each through the function the owner's own decision uses, and
each is recorded as a project event
(`supabase/migrations/20261220060000_standing_project_authorization.sql`).
Coverage is `project_standing_authorization`: an unrevoked row of an owner, and
the project's actor and conversation bound to that owner
(`standalone_verify_scope`). A guest, a managed agent or an unbound
conversation is never covered.

| Decision | When | Through | Recorded as |
|---|---|---|---|
| First terms | when the project is created (`create_work_project`) | the platform maxima instead of the column defaults: allowance `maxProjectTokens` (source `user_approved`), deadline `maxDurationSeconds` after creation; missions and coding jobs keep their defaults. A project whose conversation was bound to the owner only after its creation gets them just before its financial authority (`developer_standing_apply_project_terms`), and only in place of untouched column defaults | `project_standing_terms_applied` |
| Financial authority | just before the scheduler would wait for it (`project_org_schedule_hierarchy`) | `project_org_authorize`, ceiling and per-call bound at `organizationCeilingCapMicrousd` | `organization_standing_authorization_applied` |
| Changed objective | at the same point, when a clarification changed the objective the authority is bound to | `project_org_reauthorize_objective`, ceilings unchanged (below) | the same event, decision `organization_objective_reauthorization` |
| Scope approval | in the transaction that saves the specification (`finish_work_project_lifecycle`) | `control_work_project('approve')` on the exact saved hash, once the financial authority is current; the proposal is not published | `scope_standing_authorization_applied` |
| First delivery plan | when the upkeep finds a development task for which nothing was ever granted (`developer_first_run_baseline`) | the ordinary proposal from the commit the first run starts from, decided by `developer_standing_decide` | `lifecycle_standing_authorization_applied` |

- Only an owner-level row gives a project its first terms, because the project
  does not exist yet; the rule is the one coverage applies afterwards (created
  at or after the row was granted).
- A provider trial's financial authority and scope approval are never standing
  decisions; they keep the trial's own controls. No new trial or benchmark
  project can be created: the functions that did are retired.
- A scope without a repository, an exact baseline or a deadline still ahead
  waits for the owner as before, and questions about the requirements
  (`awaiting_input`) stay with the owner.
- A decision once made is kept; a revocation stops the later ones only. Usage
  is metered, reserved, settled and recorded by the unchanged ledgers.
- The application asks the same question (`standingDecidesProject` in
  `lib/projects/standing-authorization.ts`). For a covered project the replies
  to a new project, a change proposal, a clarification, a project context and a
  repository answer say that the standing authorization covers the approvals;
  the project panel shows no financial, scope or spending card; and a blocked
  project announces no spending request. The progress text that a covered
  change proposal, clarification or project context stores and publishes
  (`create_project_followup`, `control_work_project`) does not say that an
  approval is required either.

### The Project Director's opening decision

A new project's Project Director first records a plan for the current objective, declares the areas the project needs and
staffs them; until that opening is complete it stays the next to decide and no assigned work starts. A declared area is
staffed when a worker of the Director holds exactly that area. A plan may
declare no area when direct workers suffice, but an opening that appoints nobody is never complete, because no phase would
have a worker. `project_org_plan_gap` is the one definition of the rule: it returns what is missing and the decisions that
settle it, or null. `project_org_plan_ready` answers from it, and the refusal of `ready`
quotes it, so the next session is told what to appoint. A refused decision stores none of its commands, so the refusal
asks for the whole decision again; it stays within the 350 characters the server keeps of a refusal for the next session.

### The workers that carry the phases, and what the application decides itself

Which team a project needs is no matter of judgment: one worker writes the code and the reports, another one that may not
write code reviews them, and one of the two or a third one researches. `project_org_staff` is the one definition of these
workers. It reads the direct workers of the Project Director: their tools, what their agents may do, their deadlines and
dependencies, and whether the Director's own package names them; never a name, an area or a number of nodes. In a covered project
(`project_usage_metered`) the opening rule, the teams of research, specification and assessment (`project_org_phase_team`), the
first scope grant, the coding package and the roles offered for it follow it, and the evidence of that package and the closure ask
only for this pair, whoever else reports to the Director. Independence follows from the tools: authority passes down only from a
node's own tools, so nobody below a report without `development` can write code. A start is measured with the workers it runs with
(`project_start_measure`), and the one repair of a refused research runs with them too (`recover_project_research`); its default
team need not be appointed at all.

For a covered project the application makes three administrative decisions itself
(`20261222111200_covered_projects_open_themselves.sql`). It makes them in the scheduler's own transaction, in an ordinary
management session and through `project_org_decide`, so every check, contract and record is the one of a manager's own answer.
No model is called, the session says `decidedBy: application`, and the project event is `application_decision`.

| Decision | When | What it contains |
|---|---|---|
| The opening | while `project_org_plan_gap` names something, from the first scheduling of the project on, and again when the request changed or a needed worker is gone | the saved plan, or a plain one when there is none; an appointment for each role that nobody can carry, first from the project's own team; `ready`. Every appointed worker stays |
| The contract of saved work | when a research, specification or assessment assignment can run and has no contract, and once more when it came back to its manager; also for the correction of a coding report that its independent review returned | the saved instruction, worker, capability and time, with an estimate of at most half of the time that is left |
| The word to go on | during research and specification, as long as no exception is open with the manager and no work of its own was ordered; before the coding package is ordered, once the manager was heard about the present step: it had the result of its own organization work before it and ordered more, or its last answer about research or specification was refused. Work it ordered is done first, and what came up since is put to it first | `ready`; an open question put to the manager goes one level up first |

Work that a lead ordered goes on as its lead ordered it. The application gives no order and replaces none, and between the
orders of one decision it decides nothing, as nobody is asked there (`project_org_orders_continue`). An order that waits for a
worker whose time ended, or whose agent was archived, ends like one that was replaced, and its lead is flagged; it used to fail
every pass, before anyone could be appointed. The same order again is refused, so its lead is not asked in every pass. When a
worker is missing as the next version of a refused plan is due, it is appointed first (`project_org_plan_step`).

The managers keep everything that needs judgment. New words of the owner are planned for by the Director, an exception goes to
it, and it orders the coding package. A phase in which none of this is open has nothing to decide, so nobody is asked
(`20270101150000_planning_ends.sql`). What follows a specification needs no
manager: an approved plan is saved, and a refused one is corrected. The coding package, its evaluation and its repairs are never
decided by the application. When the application appoints a worker or gives
a contract while the manager is also to be asked, because of the result of its own analysis or of a question that came up since its
last session, the manager is asked afterwards.
When a project waits for its package and nobody was asked, the Director is asked, once, and again after each recovery interval;
so a Director that never orders it is asked at that pace, not in every pass.

An assignment keeps the model it was given. The first call of a project's assignment routes; later calls, continuations and
revisions take the model of its last completed call from the ledger (`mission_model_selection`), and it is chosen again only when
that call failed or the model is no longer admitted. Which assignments share a choice is said in one place
(`mission_selection_assignments`): the plan, its corrections and the Director's decisions are one author for the whole project, and
all its reviews one reviewer. So a project chooses its author and its reviewer once, and a reviewer never takes over the author's
model. The work of every other phase shares a choice only inside its own mission.

The research of a covered project is one report (`singleReport` in lib/missions/worker.ts): one researcher writes it, another worker
reviews it, and only a report above its word limit is shortened by a model. Nobody plans the research, divides it, or writes its
findings a second time, and its reviewer gets the report once.

A specification is checked by code before its review, and a refusal names every defect with its field (`planProblems`). A covered
project's writer answers a refusal, of the code or of the reviewer, with edits of the named places
(`lib/missions/specification-edits.ts`), which are applied all or none; the complete result is validated again and goes to the same
independent review. The agent that wrote a specification cannot review it.

Nobody above the Director of a covered project decides for it. Rule R7 of `project_org_supersede_exceptions` answers an exception
that waits for the owner, one the Director raised for itself, and a routine one whose manager was asked about it. The answer
grants nothing and weakens no security, privacy or review control; the Director reads it in its next session
(`answeredExceptions`).

A refused application decision changes nothing, leaves the session to its manager and is recorded as
`application_decision_refused`. The application does not try the same decision again until the project was resumed, its owner said
something or its work went on, so the manager's sessions keep their ordinary limits meanwhile.

A covered project keeps workers that can do its work after work was ordered from them, too:

- **A worker is lost:** its time ends, or its agent is archived. The next appointment gives the project another one, and the Project
  Director's own coding package passes to the present workers while it is ordered, rejected or in repair
  (`project_org_package_staff`), with its contracts and files and with a deadline inside their time; the event is
  `package_worker_replaced`. A coding mission that waits for the lost worker ends first, and the Director judges that attempt. A
  package under review keeps the workers its evidence names. An accepted one stays the evidence, and the present workers make the
  final assessment: the closure accepts it from a direct worker that may write code and another one that may not and did not write
  this code. A defect that this assessment finds opens the package again, for the present workers. The team of a research,
  specification or assessment mission is fixed when it starts. When the time of one of them ends before the mission, the mission
  ends and the phase starts again with the present workers (`project_org_phase_restart`, event `phase_started_again`); a plan goes
  on from its saved drafts. An archived agent finishes the mission it is in.
- **An agent is edited:** a contract names the version of its agent, and work of an older version is refused at its start. The
  contracts of work that has not ended take the present version, and the room of a request is that of the phase, not of the agent.
- **A worker was accepted** by its lead before the coding ended. The coding admits active workers only, so the two workers of the
  package are active again until the package is accepted (`organization_reporting_line_reactivated` with the reason `coding_package`).

What a project that is not covered gets stays as it was: its manager's decisions, the opening rule, the team of each phase, the
rules for its package and its closure. Three corrections reach every project, because each only ends an error that nobody could
answer: an archived agent at the first place of the project's team no longer ends every pass (`project_org_session_agent`), the
owner's resume of a project whose coding mission is active no longer ends with an internal error, and a refusal raised inside
PostgreSQL is never taken for a failed connection (`lib/missions/worker.ts`).

### Usage of a covered project is a record

A lead sizes the work it hands out before anyone has done it. Those figures (the tokens of a contract, a worker, a package,
a mission or a specification stage, and what a call reserved) used to refuse the next call, contract, appointment, package,
repair or resume, and a call that used more than it had reserved stopped the project. `project_usage_metered` is the one
question behind the change (`20261222085000_usage_never_stops_covered_projects.sql`): it is true for a project of an
organization that a standing authorization covers and that has no controls of its own (a provider trial, a benchmark
project). For such a project

- every call is still reserved, settled and recorded with its exposure, and no recorded figure refuses it: the room of a call
  is what one call can hold, and a call above its reservation is recorded, named in the project's history
  (`usage_above_reservation`), and neither stops the project nor freezes the coding account;
- the calls that write up and review a delivered result are booked on the coding account and recorded there; the figures of
  the last delivery plan bound the coding runs, and no other call;
- a call whose answer never came blocks nothing for good ("A call whose outcome stayed unknown" below);
- a lead's figures for its workers, contracts and packages bound nothing, and no share of another worker has to move for a
  review;
- the ways back of a stopped mission (a retried review or specification, a recovered dispatch, a provider that answers
  again) stay open whatever the mission has used, and a project that an earlier release stopped for its usage resumes by
  itself; a job that such a figure refused before any model answered gets the one recorded rerun every failed job has.

Its share of the usage was also the only thing that ended two loops, so both are spaced instead
(`project_org_management_resting`, supabase/migrations/20261222095000_manager_pause_corrections.sql). A manager below the
Director whose decisions were refused twice is not asked again at the next pass, although its work still waits for it: its
superior has the exception and decides first, and the manager is asked again after 5, 10, 20 and then every 30 minutes,
counted from its last refused session. The refusals are the ones the scheduler counts when it hands the matter to the
superior: in development since the approval of the scope, and only those of the present leader. A lead whose own assigned
work failed twice in a row waits the same way before it decides about it again, unless other work of the phase, a
submission of a manager below it, an exception that neither the failed work nor its own rejection of it raised, or a
package waits for its decision. A phase that this lead could have closed waits with it: it was asked after each failure
and assigned the work again. The interval stays below the time after which a project without progress is stopped. A
decision that changes something or work that is completed ends it, and so do a decision of the superior about the
manager itself and a word of the owner that the lead has not heard: one that came after its last session began, also while
the failing work still ran. While one lead rests, another one whose last answer changed nothing does not stop the project.
The root keeps the interval of the standing resume ("A management session that fails" below), and so does a project whose
refused job lets it continue: when that job is not offered again, each further resume waits longer.

Leases, deadlines, statuses, scope, the reviewer's independence, verified models, the attempts of an assignment and a package
and the repair cycles are no usage and apply as before. A coding run still follows its delivery plan ("The delivery plan"
above): the plan bounds each run, and a run that uses it up is followed by the next plan. Every other project keeps every
limit. The server asks the same function where it would refuse a request first (`lib/missions/request-budget.ts`,
`lib/projects/organization.ts`).

One figure stops a covered project: its spending ceiling (next section).

### One spending ceiling for the whole project

Every project has a ceiling in dollars for everything it spends, from its research to its release
(`20270101140000_project_spending_ceiling.sql`, `project_spending_ceilings`). A project without an own amount has $5.

- **What counts** (`project_spending`): every settled call at its recorded price, and every open reservation at the most it can
  cost, over all missions, tasks, coding runs, plans and restarts. A call whose model has no verified price is counted at a
  conservative price, never at nothing. The longest answer of a mission is `LARGEST_MISSION_REPLY`; the database holds as much
  for it (`20270102020000_largest_mission_reply.sql`). Not counted: the fee a provider takes for each web search of a research
  call, about a cent, at most four in one call.
- **No call starts beyond it.** The reservation of a mission's call, the admission of a coding run and each of its requests ask for
  the room that is left (`project_spending_hold`) under the lock that every reservation takes, so two workers cannot use the same
  dollar. A new plan, mission, task, run or reviewer starts no new count.
- **What happens at the ceiling.** The running step ends at its next request, its work is saved as at every other end of a run, and
  the project is `blocked` with what it spent, the ceiling and how it goes on. The owner is told once. No schedule, release, recovery
  or standing authorization takes it up again.
- **While other work of the project still runs,** the refused step only waits: those answers are paid for, and their reservations
  shrink when they end. The project stands still once nothing runs and there is still no room.
- **Only the owner raises it,** in the project's conversation and with an amount ("raise the spending limit to $8"). "Continue", an
  answer or an amendment does not. "Continue" works again only when open reservations cost less than they held and the refused
  step fits below the same ceiling. The change is recorded as `spending_authorized`
  (`project_authorize_spending`). Provider trials and benchmark projects keep the dollar limits of their own.

### What a contract states by itself

A decision is stored completely or not at all, so one wrong fact in one contract refused all of it. Leads were asked to copy
or work out facts that the application already knows. `lib/projects/smart-completion.ts` now states them in every contract a
lead writes, before the checks:

| Fact | In | Stated as |
|---|---|---|
| `parentObjective`, `estimate.basis` | every contract | the objective of the node that decides; `declared_inventory` |
| `deadline` | appointments, contracts, packages | the latest that the worker's, the lead's and the project's deadlines permit |
| `maxAssignments`, `paths` | an assignment; read-only package work | one assignment and no files; a package contract at most the package's attempts, and one where it names no number |
| `capability` | an assignment whose contract names none; saved lifecycle work | the capability of its command; what the saved work needs (its role, or the capability it was planned with) |
| `tokens`, `estimate.tokens` | every contract | raised where they do not cover the estimate, or a research call's reservation; at most the largest figure a contract can state (999,999,999) |
| `inventory[].contextChars` | saved lifecycle work, packages, and direct orders (`assign`) where usage is a record | lowered in proportion to the room of one request; the request itself is bounded again when it runs. A package for a later milestone has the room of its workers' own input until that milestone is current |
| the package's `tokens`, `maxAttempts`, `deadline` | `commission_package`, whichever lead and milestone | what its own contracts need, within what the project permits; the deadline is the earliest of the three workers it names, its lead and the project. Where usage is a limit, a lower `maxAttempts` of the lead stays |
| the package's `ceilingMicrousd` | `commission_package` that names none, where usage is a record | the ceiling recorded for the project |
| the package's `writerId` | `commission_package` of a Project Director, where usage is a record | the worker that codes: a Director's own package has one worker for the code and the report, and PostgreSQL accepts no other writer there |
| the saved contract | a correction (`expectedContractHash`) | the exact saved contract with its resources raised |

What a lead decides is never written or changed: the objective, deliverable, instruction, acceptance criteria, reasons and
estimated time of a contract and the exact files of a coding contract. A missing or oversized one is refused by name, as
before; where usage is a limit, work that a lead assigns directly with more inventory than one request holds goes back to be split, and assigned work
whose command and contract name two different capabilities goes back to be decided. A package that names a worker who may not
do its work is refused for that worker, because its facts come from the three workers. A refused size or share names its
numbers for each command that was over, with the number of the command when there are several. A correction that the
application computed itself keeps the answer of PostgreSQL as its record: the owner's resume of a project without a standing
authorization recognises it. The checks of PostgreSQL are unchanged and see the completed contract.

A Project Director without an organization below it commissions the one package of the approved scope itself: its developer
codes and writes the report, and a direct worker without `development` reviews both. How many others report to the Director
makes no difference (`20261222110500_direct_package_staff.sql`). PostgreSQL used to count the nodes of the project as well, so a
project with one worker more could plan its work completely and never start it. The same pair makes the final assessment
(`20261222110600_package_pair_assesses.sql`), because the closure of the project accepts no other one; before, a project with
further workers gave it to its default team.

A refused package names everything that has to change:

- A worker who cannot do its part is named by its field (`workerId`, `writerId`, `reviewerId`) with the tool that part
  needs: it has no such tool, is neither active nor accepted, is no direct worker of the lead, or its deadline has passed.
  The facts that the application takes from the three workers are not listed beside it, because another worker supplies them.
- The share and the deadline of the lead are read from its complete saved record. Where usage is a limit, the packages of one
  decision take their tokens from that share in the order of their commands. A package that is over takes nothing from the
  next one.
- Where usage is a limit, a contract that exceeds what its worker's share has left is named with both numbers
  (`smart.tokens`, in a package `tasks.<role>.tokens`). So is its estimate where that exceeds the share: the application
  raises the tokens to the estimate, and a manager who lowers only the tokens would get the same refusal again.
- A package whose coding start would not fit is refused before it is commissioned ("A plan or a start that is too large"
  below). Every package of the decision is measured first, so that one answer holds all numbers.

The size that saved lifecycle work may declare never exceeds the request it runs in: `project_lifecycle_context_limit` in
PostgreSQL and `lifecycleContextLimit` in the server are the same rule, and a test compares them. A game's specification and
the independent review of its assessment may declare 96,000 characters, everything else 48,000. The request itself
(`missionInputLimit`) also holds 96,000 characters for the independent review of a specification, a coding milestone and an
assessment and for every revision of one that the review returned, in every project.

The first limits of a coding package (`project_org_initial_native_package_limits`) keep room for its composition and review.
Once a delivery plan had raised both of those contracts to the package's whole room for completion, the sum counted that room
twice, and no later attempt had limits at all; the room is now never more than the package has beside its development.

### An order reaches its worker with what it names

A lead orders analyses, research, texts and repository reviews directly (`assign`). It writes them from its own view of the
project: "review the plan of assignment …", "compare it with the owner's requirements". The worker sees nothing but its own
request, and that request held the text of the order and three identifiers. The worker reported that the material was
missing, the lead ordered the same again, and the project went in circles: in the first two real projects 17 of 22
ordered analyses ended this way. For a project whose usage is a record, `project_ordered_work_material`
(`20261222100240_ordered_work_material.sql`) now collects, for the worker that holds the assignment:

- the contract the lead wrote, with its deliverable and acceptance;
- the owner's objective and answers;
- the completed result of every assignment of this project whose identifier the inventory, instruction, objective or
  deliverable of the contract names, in the order of the names, and after them the results of the earlier orders of the same
  decision. The result of an order comes with the beginning of that order's text and the time its work ended. The sessions of
  managers are decisions and are never passed on;
- the names that stand for no such result, and the earlier orders of the decision that ended without one, with the reason
  (`20261222100250_ordered_work_corrections.sql`). An identifier of another project is only such a name.

`lib/missions/ordered-work.ts` lays this out in the room of one request: the order is always whole, short texts are too, and
long ones share what is left and say that they are shortened. A repository review keeps the room of its source files. It is
offered the files that its order names first, because the list of a large repository ends early; a readable file that the list
leaves out can be chosen as well, and a chosen path that does not exist is reported instead of failing the order. The
instruction of the leads says what a worker receives, so that an order names the assignments it needs by their full
identifiers and writes every other fact into its text.

An answer that is cut at its limit is repeated once, on the same model. Where usage is a record the repetition has the whole
room of an answer (12,000 tokens) at once; elsewhere it has twice the first limit, at most the same. An order for a complete
corrected plan used to fail when the plan needed more than twice the small limit of ordered work.

The orders of one decision are saved at the same moment and used to run in a random order: a review could run before the
text it was to review was written. They now run as their lead listed them (`project_org_order_position`), in every project.

A worker had one order at a time. When the first order of a decision had failed, the second one stayed in the queue, and the
lead that ordered both again was refused because of it, session after session. Where usage is a record, the newest decision
of a lead holds (`20261222100255_orders_follow_the_lead.sql`):

- An order replaces the one that its worker has from an earlier decision and that has not started. What was replaced is
  recorded (`organization_order_replaced`). One decision may give a worker several orders.
- An order that still waits when its lead orders something else runs after the newer orders and gets their results
  (`project_org_next_order`). A lead that orders only the failed work again can count on the waiting review of it. Of
  several leads the one whose next order has waited longest has its turn.
- The orders of one decision run one after the other, and the lead is asked when all have ended or one has failed
  (`project_org_orders_continue`). What the owner says in between comes first: the lead hears it before the next order runs.
  What is left of the decision with the failed order, or of an earlier one, waits for the lead, also while the lead rests
  (`20261222100265_failures_and_owner_words_first.sql`). Where usage is a limit it is asked after each order, as before.
- An order whose mission the owner's words have stopped has ended, and its worker can take the next one.
- A lead that names an ended order in `authorize_assignment`, or one that has not started, wants its work done. The
  application makes a new order of it, with the saved contract and what the lead changed. Of the orders that failed or were
  replaced a lead sees only the newest one of each worker.
- Only completed work resolves an exception. When a lead resolves one with failed or unfinished work and orders new work in
  the same decision, the exception stays open and the work goes on.
- An order that no worker can take is refused with the reason and the workers that could take it.

In every project an order that failed or was replaced has ended. It used to count as unfinished work for ever, so a small
project with such an order could not be completed. What a failed order left open is its exception, which must be settled.

A lead can only guess how long the named texts are, and most decisions that these projects had refused were refused for a
guess slightly above the room of one request. The size of a direct order therefore refuses nothing where usage is a record.
Where usage is a limit, an order keeps the request it was sized for, and a list that is too long goes back to be split.

### A plan is written against the repository

The specification names files, routes, selectors, visible texts, helpers and tests. Its writer and its reviewers had only
the research, which reads the web, so a plan for existing software was written against a repository nobody had looked at.
Its review then refused it for exactly that: baseline claims without evidence, test hooks and directories that do not exist.
A Project Director that ordered a repository review first got no further: the file list its worker chose from ended after 430
of 2,136 files, at the letter "l" of the alphabet, so four reviews in a row reported that the source was not included.

For a project whose usage is a record and that has a repository, the first step of a specification mission that writes now
reads the repository before it writes (`lib/missions/specification-reading.ts`):

- It reads the commit the work starts from: the verified head or the starting commit of the earlier work, otherwise the head
  of the default branch.
- A model chooses up to twelve files from the names of the readable files, by directory. It gets the outcome and, where they
  exist, the earlier work's files, the plan and what its reviews found, the current review first. A second choice follows with
  the first excerpts at hand, unless the first answer says that it is complete. In a very large repository the list shows the directories and names closest to the assignment
  and counts the others, which can still be chosen.
- The excerpts share 45,000 characters. A file that fits is shown completely; a longer one is shown around the wanted words,
  its declarations, routes and hooks, with the line numbers of the file. `layout` names what lies beside the files and counts
  the rest.
- A chosen path that does not exist in the commit is reported as absent, so nobody has to guess whether it does. A path that
  exists but was not read (a directory, a secret, a lock file, a file of another kind or of more than a megabyte, a file the
  host did not deliver) is reported as not read, so nobody takes it for missing.
- The reading is saved once for the mission (`mission_repository_readings`, `checkpoint_mission_repository_reading`,
  supabase/migrations/20261222100270_specification_reads_repository.sql), because the context of an admitted mission can no
  longer change. The writer, both reviews and the revision see this one reading, and a review a lead commissions is prepared
  with it, so nobody judges a plan by another commit than the one it was written against. A mission that corrects a refused
  plan reads the same files as they are then, and those that the findings name, without asking a model which (`earlierChoice`).
- The phase rule says what follows from it (`specificationPhaseRule`): every existing name in the plan comes from the reading,
  the earlier work or the request; every other name is new, and the plan says that this work creates it. It also says how the
  browser contract is executed: on the built application without network, sign-in or stored data, and on the deployment in a
  signed-out browser. The contract covers what the application itself shows there. What needs a session, an AI model, saved
  data or another person stays a requirement, names its own proof and is judged after deployment.
- A specification with a reading has 96,000 characters for a request and room for a complete plan in every step. When a
  request would be longer, the reviews of older versions and the end of the research give way first (`fittedPlanRequest`),
  then the excerpts (`requestWithReading`), never the plan, its newest review or the requirements; the lines that declare or
  address something stay longest.
- The writer of a revision gets the reviewer's own advice beside the checks that failed.

A repository that cannot be read does not stop the work, and neither does a choice of files that fails: chance files are not
saved as the mission's view of the repository. The step continues as before, its saved result says why
(`repositoryReadingUnavailable`), and the next step that writes tries again. A choice of files takes at most 45 seconds, each
call to GitHub 15, and no second choice starts after 70 seconds, so that the plan keeps most of the worker's time; a text that
still runs out of time is written once more with the saved reading. A project whose usage is limited keeps the calls and
requests it was planned with. When a project stops being covered while its plan is written, the requests with the reading may
need more than its mission is allowed; it then waits at the review and goes on once it is covered again.

Ordered repository reviews (`repository_review`) and read-only audits use the same selection. The files that the order names
come first, a file that the list leaves out can be chosen, and a path that does not exist or was not read is reported instead
of failing the work. When the answer names no file that can be read, or has a wrong form, the files whose names are closest
to the order are read and the record says so; a provider that does not answer is asked again by the next attempt. Where usage
is a record, a review chooses twice and shows up to eight files with 24,000 characters; otherwise it chooses once, and its
question and its six files keep the size such work was planned with. Where usage is a record, the files are chosen for the
order together with the texts it names. The excerpts take the room that the request leaves.

### A step thinks before it answers

OpenAI's reasoning models answer without any thought when a request names no effort, and no request named one. In six
days all decisions of the leads, all ordered analyses and all versions of a plan that such a model wrote came that way.

Where usage is a record, a step of a project now states the effort, and has the room and the time that it takes
(`thinkingCapacity` and `thinkingRoom` in `lib/missions/request-budget.ts`, `executeMissionModel` in
`lib/missions/model.ts`):

- **Which steps.** Decisions, ordered work, plans, reviews and reports, also those of a coded package and of the final
  assessment, think with medium effort, and the few named corrections of a saved text with low effort. The choice of
  source files is a short list, and a request with research or calculator tools goes on in the same conversation: both stay
  as they were. A writer that simulates thinks, and its thought travels with that conversation. Unchanged too is
  every model of another provider, which decides about its thought itself, and every project whose usage is limited.
- **Room.** A reasoning model spends the thought and the text out of one limit. The thought has 12,000 tokens of its own
  (4,000 for named corrections) on top of the room of the text, or what one call has left of its 120,000. With less than
  2,000 left the request names no effort.
- **A cut answer.** When the thought has taken the room of the text, the answer ends at its limit. It is repeated once on
  the same model, with the same room and low effort. An attempt that follows an answer which did not come in time thinks
  with low effort too: the same request would be lost a second time.
- **A remark.** A model that thinks may send a remark before its answer and marks it as `commentary`. Only the answer is
  read (`boundedProvider` in `lib/orchestration/bounded-provider.ts`).
- **Time.** Every request that thinks may take 290 seconds, because the runtime gives up on a silent request after 300: an
  answer that uses its whole room has to be back before its request ends, since a lost one stays unsettled for an hour. The lease
  of such a step is twelve minutes instead of six (`20261222111100_a_step_has_time_to_think.sql`), a call that it reserves
  does not make it shorter, and `missionExecutionDeadline` ends the step two minutes before it. The scheduled route lives
  as long as that lease (`maxDuration` in `app/api/internal/missions/run/route.ts`).
- **The next step starts at once.** When a step ends with progress, or a pass brings a project to another mission, phase or
  milestone, the scheduled route calls itself (`?next=1`). That call answers at once and then runs the project passes that are
  due and the mission steps that they started, with the leases, the claims, the three steps at a time and the limits of
  before. The same holds after a coding run has ended: when the upkeep recorded its result, decided its plan or continued it,
  the call follows, and there the next coding run is dispatched and what the upkeep finds due is done (`runProjectSteps`, at
  most four rounds). The schedule still notices that a run has ended. An answer that did not have the required form is corrected at once (`correctAtOnce`,
  `20270101110000_corrections_start_at_once.sql`). A step that failed, one that waits for something outside, a retry after a
  provider or connection failure and every deliberate pause keep their time. The schedule still runs every minute and alone
  does the recovery and the reconciliation: whatever the call does not reach starts with it.

The result of a step names the effort it was asked for (`requestedExecutionEffort`), and the receipt of its call the
tokens of the thought (`output_tokens_details.reasoning_tokens`).

### A changed objective

A clarification (amend, answer, context) changes the objective the financial
authority is bound to. `project_org_authorize` never amends an existing
authority, and the owner's card was hidden once one existed, so the scheduler
waited indefinitely. `project_org_reauthorize_objective` now binds the same
authority (same owner, ceilings, per-call bound and autonomy) to the exact
current terms: on the standing authorization as above, and otherwise when the
owner confirms the card "Confirm the updated objective", which shows the
current project terms and asks for no amount. It applies the checks of
`project_org_authorize` (the owner's binding, the exact objective and displayed
terms, no provider trial) and re-binds only a stale binding of the same owner.
The authority and its new `organization_financial_authority` event are stamped
together, `organization_objective_reauthorized` records the prior and the new
objective, the earlier receipt stays, and a replay changes nothing. An
uncovered project that the progress watchdog blocked while it waited stays
blocked after the confirmation until its owner resumes it.

### Platform maxima

`developer_delivery_platform()` holds the absolute maxima. They are the largest
values the columns behind them can hold (two thousand million tokens per account
and per project, ten million calls, a twelve-digit organization ceiling), not a budget:
ordinary use of a small project had reached the earlier values, and the next
plan could then not be formed at all. A delivery is bounded by its plan, which
the ledgers enforce call by call. `developer_validate_limits` and the project
allowance constraint read the same maxima, and so does the ceiling bound of
`project_org_authorize`, which had kept an earlier, lower literal (the owner's
card keeps its own input bounds); `config/delivery-policy.json` keeps
fallback copies that a test compares with the database. The price bound of the
ledger is the exception: the ledger refuses a dearer call at admission, so a
plan refuses it too.

## 3. The decision and guaranteed capacity

- `developer_lifecycle_decide` re-derives the terms from the ledgers inside the
  transaction and refuses anything that differs from the stored proposal. It
  raises every affected ledger (task, project, mission, organization) to at
  least consumed + plan maximum, never lowers one, records the decision and the
  approval, and then checks capacity. If any ledger would still be short for a
  reason that is not transient, everything rolls back.
- "Guaranteed" has one meaning: every ledger admits the whole remaining plan.
  `developer_delivery_capacity` is that check. Dispatch claims and execution
  grants call it and raise `DELIVERY_CAPACITY_NOT_GUARANTEED` without consuming
  the approval; the coding host checks it again before asking for its grant and
  stops with the typed reason `capacity_not_guaranteed`.
- One decision authorizes the whole delivery. When a run stops for a
  continuable reason (run time used up, infrastructure, an inconclusive
  verification, a newer qualified production release), the system continues
  under the same decision (`developer_lifecycle_continue`) up to the plan's
  number of runs and inside its window. Terminal reasons (`plan_exhausted`,
  the window ending, the run limit) need the owner again; they are reported as
  such and never retried silently.
- The window of a new plan is never shorter than the one before it while the
  earlier approval can still authorize work. An approval is dispatched and
  granted once: after its grant, or after its dispatch ended without one, the
  new plan's own window counts, also when it ends earlier.
- A decision and a continuation revive everything the ended run left behind:
  the task, its assignment, its mission and the project, and its work package
  as long as no manager decided about it. A package in review becomes `running`
  again (`project_org_revive_reviewed_package`), and the terms are offered for
  it (`developer_delivery_terms`). A package that a manager accepted, rejected
  or sent to repair, or that has a newer attempt, keeps that decision; a plan
  for it is refused (`work_package_not_running`). One exception in a covered
  project: a package that was rejected although its latest attempt holds no
  saved work, because no coding run of it was ever granted or every granted
  one left no record (`developer_task_without_record`). Nothing of it was
  judged, so a plan that can be made goes on with it. Otherwise a plan that
  could not be made for a long time would leave the project standing still
  with its attempts used up.
- A run that stops because its workers made no progress (`no_progress`) is
  final for the release that produced it: the same release never retries it,
  and the owner is asked. When the qualified production release is a different
  one, the system issues the plan's next run under the same decision, because a
  stall is often caused by the platform (workers given unusable input) and a
  corrected platform should not cost the owner a second decision. Limits,
  ceiling, window and number of runs stay as approved; the continuation records
  the reason and both release commits. The coding host follows the same rule:
  a checkpoint that recorded "no progress" is refused by the approval that
  recorded it and attempted again, from a fresh verification, only under newly
  issued authority. In a covered project that authority is a new plan decided
  under the standing authorization, and the same failure is not followed twice
  ("The same failure twice" below).

### A task that never ran

Work only happens under an execution grant. A development task for which nothing was ever granted has no checkpoint
of its own: it is still at the commit its first run starts from, whatever dispatch attempts were made. The same holds
while every granted run of the task ended without a record (below). Its delivery plans are made from that commit.
`developer_first_run_baseline` (supabase/migrations/20261222100000_first_run_baseline.sql and
20261222110700_run_without_record.sql) returns it (the `baseSha` of the binding the task's first approval was issued
for) only while every execution grant, every budget call and every model call of the task belongs to a run without a
record, and every approval of the task is unrevoked, was decided or continued from this same baseline, and is unused
or belongs to such a run. Two kinds of task are attested:

- never attempted: no attempt marker, no receipt, issue or pull request, and no claimed dispatch;
- attempted without a usable run: a plan from this baseline was decided and its dispatch was claimed, but no run
  received a grant, or every run that received one left no record. The task records no pull request, and no receipt
  other than a `BLOCKED` one.

The server also requires that no work-in-progress tag of the task exists, apart from the tags of runs without a
record, and that the commit exists in the repository (`firstRunEvidence` in lib/agents/development.ts). A task with one
granted run that left a record is never attested; it keeps the checkpoint rules of every other task.

- The upkeep reads a task that was never attempted even while it is `dispatching`. While its first approval is live it
  proposes the plan: under a standing authorization the plan is decided at once and the decision cites the
  authorization; otherwise the proposal is announced and the owner decides it. Once the first approval's window ended,
  the task is planned only under a standing authorization; without one it stays exactly as it is. A revoked approval is
  never planned again.
- The same gate holds for every `dispatching` task that awaits a dispatch claim (its saved state names an approval and
  no claim). While its newest approval is live, the task is the dispatcher's. Once that approval lapsed unclaimed, the
  upkeep plans the task again from its position (the baseline, or the checkpoint of its latest granted run) under a
  standing authorization; without one, or when the authorization cannot be read, it stays as it is, and a revoked
  approval is never planned again.
- The position and continuation rules accept exactly that baseline and nothing else
  (supabase/migrations/20261222100100_first_run_delivery_plan.sql). A chain in which no granted run left a record has
  no other checkpoint. A release that moves before the claim is rebound under the same decision from the same
  baseline, and a claimed dispatch that never received a grant continues under the same decision from the same
  baseline (below).
- A plan from the baseline is decided, and its dispatch is claimed, only while the organization is ready for native
  work of the task. `project_org_native_ready` reads the organization's own conditions (the project's deadline, status
  and approved scope; the organization's authority for the current objective; the task's worker node with its
  deadline, its dependencies and its scope grant; the package binding) and names the one that fails; it writes
  nothing. The position rule answers `organization_not_ready`; the dispatcher asks before the claim and records the
  refusal `organization_not_ready` with that condition (`organization_readiness_unavailable` when the answer cannot be
  read); the claim refuses as well. Nothing is claimed or sent, and every later pass asks again. The position rule
  does not read the deadlines of the project and of the worker node (`project_org_native_condition` without the
  deadlines): the decision of a plan moves them to its own cutoff, and the claim reads them after the decision. A
  plan whose window ended without a grant is therefore followed by a new plan from the same baseline, like the plan
  of every other task.
- The first approval of a task names no plan, so its claim could only be refused. For a project a standing
  authorization covers the dispatcher leaves it to the upkeep, which makes the plan; no refusal is recorded. Every
  other project keeps the recorded refusal, also when the coverage cannot be read.
- An organization task stays prepared while the newest approval of its delegated approval's chain is live and no
  approval of that chain was revoked, so a plan decided from the first approval keeps it prepared after that approval's
  own window ends.
- The first authority of an organization task is prepared in one database transaction (`project_org_prepare_native`).
  When that call fails (a timeout, a price verification that is being renewed, a dependency that is not finished),
  nothing was granted and nothing was sent: the task stays `dispatching` and its worker prepares it again at every poll
  for `upkeep.preparationRetrySeconds` after the task was created. The recovery of parked dispatches
  (`recover_project_development_dispatch`) leaves such a waiting task alone. After that time, and at once when the
  database answered with an exception for the responsible manager, the task is `blocked` and that manager decides. The
  very first request also saves the task's input and creates the task. While the task does not exist nothing was sent:
  a passing failure of that request is repeated like every other one, and an input that was not saved yet is no
  conflict.
- When the first plan cannot be made, the upkeep records why (event `lifecycle_proposal_impediment`) and tries again
  after the recorded delay. In a covered project the worker stops the task with that reason
  (`firstPlanImpediment` in lib/agents/development.ts), and the upkeep plans the stopped task like before. Its manager
  could only order another attempt, which starts from the same commit and gets the same answer. So as long as the task
  holds no saved work, the manager is not asked at once, only after eight hours of failures or two silent ones
  (section 6). Whatever the manager decides then, the upkeep goes on trying with the latest attempt and continues it as
  soon as a plan can be made (above). In every other project the task waits as before and shows the recorded reason.
- The first dispatch of a task opens the task's first issue, as for every first run; the run that issue starts is the
  one the reconciliation accepts. A later plan from the same baseline is dispatched on the issue the task already has
  (the saved one, or the one found by the task marker). That issue must be the owner's, begin with the task marker and
  carry a signed handoff of this task, project, account, scope, contract and baseline for an approval of this task;
  otherwise nothing is claimed (`predecessor_issue_unavailable`). The dispatcher saves that the run of this dispatch
  is started by a workflow dispatch (`external.developerDispatchEvent`) before it sends anything, then replaces the
  issue's request and dispatches the workflow; the reconciliation then accepts the run that workflow dispatch started.
  When that cannot be saved, nothing is sent. A task that has no issue gets its first one. An approval that already
  has a successor is history and is not inspected.
- The coding host starts the run of a plan from the baseline fresh from that commit when the database attests the
  baseline for the approval and no work-in-progress tag of the task exists (tags of runs without a record are left
  out), whatever earlier attempts left behind; otherwise the run is denied before any grant. An interrupted phase of it
  is not started again inside the run: every started phase takes one round of the plan, so the run stops with its
  position kept and the plan's next dispatch continues it.
- A granted run that ends unfinished leaves a checkpoint of its own. A run that saved none, and whose workspace still
  stands at the commit it started from, records the position it started from as a boundary checkpoint (the unchanged
  source, or the unfinished work it restored when no phase came to continue that work). The server authenticates that
  record like every other checkpoint, and the task continues from it. A failure while the host prepares a granted run
  is recorded like a failure of the run: with one typed stop, the run's position and its final state. Before the
  implementation produced a candidate, a checkpoint carries only the plan's round count; it is restored as an
  unfinished implementation.

### A claimed dispatch that starts no work

A dispatch is claimed in the database before anything is sent. A run receives its execution grant only through the
signed handoff of its dispatch, which is valid for `upkeep.handoffValiditySeconds` after the claim. A claim can be
left without a run that works: the issue or the workflow dispatch is not accepted, no run starts, the run starts on
another commit than the claimed release, or the run stops before it receives its grant.

- `recoverLostDispatch` (lib/agents/development.ts) checks the claimed dispatch of a delivery plan, of a task that is
  `dispatching` or `submitted`, once the claim is older than `upkeep.lostDispatchSeconds` and the handoff has expired.
  The dispatch is lost when the database shows that nothing was granted (the approval is unconsumed and no execution
  grant names it) and every run of the development workflow that was created while the handoff was valid is
  completed. A run that is still queued or in progress may be this dispatch; a completed run that received no grant
  did no work; after the handoff expired no run can receive the grant. Runs of every event count. A listing that
  cannot be read completely decides nothing, and a granted dispatch is never lost in this way: the database is read
  first, and it is read again after the listing. A granted run has its own rule (next section).
- A lost dispatch is recorded on exactly the task row that was inspected: the task becomes `blocked`, and
  `external.dispatchStop` names the approval, the time of the claim and the claimed release, with the kind
  `infrastructure`, marked continuable. The event `developer_native_dispatch_lost` records the same. The run receipt
  is never written or changed, and a task without a receipt is recovered the same way.
- GitHub may deliver the event of an earlier dispatch late. The dispatcher records which event starts the run of a
  repeated dispatch (`external.developerDispatchEvent`); the coding host refuses, before it asks for the grant, a run
  that another event started. The grant stays with the run the task waits for.
- **The same failure twice.** Every dispatch that ends without finishing its task is recorded once
  (`developer_native_dispatch_failed`: kind, phase, cause, a signature without commits, times and other numbers that
  differ by occurrence, whether the work moved on, release and run). Before a blocked task is followed by another run,
  by whichever way, the upkeep reads the project's row of recorded failures (`standsOnFailure` in
  lib/agents/development.ts, `repeatedFailures` in lib/projects/delivery-impediments.ts):
  - The first failure is followed at once by one retry.
  - A cause that two repairs did not solve stops the project at its first such end, without another run.
  - The same failure a second time, also with others in between, or three runs in a row that changed nothing whatever
    they said, stops the project. The row belongs to the project: a new dispatch, plan, task, process or release does
    not start it again. A run that succeeded or brought the work forward does, except that new code cannot repair a
    testing environment that failed before it looked at the code.
  - A stopped project gets exactly one further attempt for each changed condition, which is recorded
    (`developer_native_condition_changed`): a release in which files that the failed operation runs on differ
    (`operationFile`; compared between the release it failed on and the running one), or the owner's "continue" after the
    latest failure (`project_retry_held_failure`). A comparison or a history that cannot be read is no permission.
  - The stop is stated by `project_hold_failure`: the project's status becomes `blocked`, its detail and its impediment
    name the blocker, the last progress and the next action, and the owner is told once per blocker. The saved work, the
    checkpoint, the plan and every limit stay as they were. No manager, planning or development session is opened for it,
    because only running projects are taken up; when the next step is the manager's decision, the project is running again
    for it. When the project goes on, it says so and the impediment is removed.
  - An impediment that keeps the next run from being prepared states the same from its second time on, a missing
    release or a run's late evidence from its third. That step only
    reads; it is looked at again after its delay (`upkeep.proposalRetrySeconds`, doubling), without a model call.
  A testing environment that failed before the candidate's tests names its cause in the stop detail: the verifier's last
  words follow "failed before candidate tests". Tests: `tests/delivery-upkeep-pass.test.mjs`,
  `tests/repeated-failures-postgres.test.mjs`, `tests/project-verifier-environment.test.mjs`.
- An account that cannot pay ends every run the same way. When the provider names that cause (`providerCreditExhausted`
  in scripts/benchmark/native-run-policy.mjs: credit used up, or a spending or usage limit reached), the run asks
  nothing again: its one request keeps its reservation like every request of unknown use, the checkpoint is saved, and
  the stop says `NATIVE_PROVIDER_CREDIT_EXHAUSTED` with the provider's code. The upkeep then pauses the task
  (`creditStillMissing` in lib/agents/development.ts): the project is shown as blocked (`project_hold_failure`), the owner is told once, it dispatches
  no run, and every `upkeep.proposalRetrySeconds` starts the workflow `provider-credit-check.yml`, which asks the
  provider for one tiny answer with the key of the coding runs, because a free token count succeeds without credit.
  Each look is recorded (`developer_native_dispatch_paused`, reason `provider_credit`); while they go on, the step stays
  the upkeep's (`project_delivery_step_owed`). As soon as the provider accepts the request, the plan's next run follows
  from the checkpoint, without a further wait. Limits, ledgers and the number of runs stay as they were.
- The dispatcher makes the check for every live approval of a delivery plan it reads. The upkeep makes it for every
  claimed dispatch of an active development project, so a dispatch whose approval lapsed is found as well. It makes
  at most `upkeep.maxActionsPerPass` repository checks per pass and takes the claimed dispatches in rotation, so one
  that cannot be decided yet never keeps the others from being checked.
- The database reads a dispatch stop as the stop of the approval it names and of no other
  (`developer_delivery_continuation_plan`). The plan's next run is then issued under the same decision (reason
  `lost_dispatch`): same limits, same deadline, the next ordinal, up to the plan's number of runs, with capacity
  guaranteed at the claim and at the grant as for every run. A task that had a granted run continues from the
  checkpoint of that run; a task for which nothing was ever granted continues from its first-run baseline. When the
  plan allows no further run, or its window ended, a new plan is proposed and decided like any other. An approval is
  dispatched once: when its dispatch was claimed and the task is blocked, the upkeep does not hold the approval for
  the dispatcher, so a decision the database asks for is proposed in the pass that reads the task and not when the
  window of that approval ends.
- The reconciliation never fails a dispatch for good that the native dispatcher claimed. When no marked issue is
  found for it, the task stays `dispatching` and the check above decides. Tasks that were not claimed by the native
  dispatcher keep their rule: after 30 minutes without a marked issue they are blocked until the accepted issue is
  identified.

### A granted run that leaves no record

A coding run normally ends with a completion receipt and with diagnostics that hold its checkpoint. Its runner can be
lost, its job can be cancelled or reach its time limit, and its work can fail to be saved. The task then goes on from
the last work that can be authenticated: the work the run itself saved, or else the checkpoint that run started from.

- **The run is known.** The coding host names its workflow run when it takes the execution grant.
  `developer_issue_run_grant` issues the grant and records the run in the same transaction (`developer_granted_runs`,
  supabase/migrations/20261222110700_run_without_record.sql). One grant has one run. The row is never changed.
- **What it left is recorded once.** The service reads GitHub after the run is completed and records the result in
  `developer_checkpoint_evidence`. That nothing usable exists is noted only an hour after the run ended
  (`checkpointEvidence.unavailableAfterSeconds`), and only from a complete listing. A download that differs from
  GitHub's own digest is read again and is never recorded. A checkpoint is stored only when the next run can use it: its
  lifecycle evidence is complete, and it has what its phase requires (`usableCompletedEvidence` in
  scripts/benchmark/native-wip-recovery.mjs). A stored checkpoint stays the record of its run for ever. A run that was
  started again by hand counts from the attempt that received the grant: what an earlier attempt left is no record of it,
  and the service asks for the granted attempt (`developer_checkpoint_evidence_pending`).
- **A killed host keeps the work it saved.** The host saves the work of a phase before every model request, and it
  replaces its diagnostics file in one step. When the runner still uploads that file after the host was stopped, the
  last saved work is the record of the run, although the diagnostics hold no final state. The same holds for a host that
  ended because a later save or its push failed (`diagnostics.wipFailure`). What came after that save is done again.
- **A run whose workflow failed after the coding work was completed** left its finished candidate as its record. For the
  coding run of an ordinary task the report job states the stop `infrastructure` with the phase `completion`. The next
  run verifies the candidate again before any model call.
- **The fact is derived, never declared.** `developer_run_without_record` joins the two records. A run left no record
  when evidence of it is recorded and none of it names a checkpoint. The reason of a note does not matter, because the
  service never looks at that run again. A run about which nothing is recorded yet, and a grant that named no run, keep
  the ordinary rules. A record that is stored later ends the fact.
- **The wait before the note.** While nothing is recorded about a run whose result cannot be used, the task has the
  impediment `run_evidence_pending`. The pass after the note goes on without a further delay.
- **The position.** It is exactly the checkpoint in the approval of that run: the record of an earlier run, or the
  first-run baseline. The position rule, the continuation rule, the server and the coding host accept that checkpoint
  and no other. The record of the earlier run is authenticated again by the same rules, from its artifact or from its
  stored copy. Several such runs in a row lead to the same checkpoint, because each of them started from it.
- **Its tags prove nothing.** The server and the host leave out the work-in-progress tags of runs without a record.
  They also leave out a later tag of the recorded run when its own diagnostics name a failed save
  (`diagnostics.wipFailure`) or hold no final state, because a push can arrive although its confirmation was lost.
  Every other tag counts.
- **A run without a receipt.** When the granted run is over for an hour and its complete listing holds no receipt that
  can be read, the server records the end it observed: `BLOCKED`, the stop `infrastructure` with the phase
  `server-observed`, and no check, commit or pull request. The upkeep looks at granted dispatches nobody waits for any
  more, in rotation and at most `upkeep.maxActionsPerPass` per pass.
- **Its draft pull request.** A draft that an earlier run of the task opened never stops the coding run of an ordinary
  task, because that run continues the saved work of the task under a grant of its own. The run that finishes the work
  opens the new draft and then closes the earlier drafts of the same task. Their branches stay. Every other kind of run
  (a benchmark, a trial of a provider, Task 4A, a run without a native handoff) is refused while such a draft is open.
- **A failed look at a run is no failed attempt.** In a covered project the assignment of a coding run that was accepted
  waits for that run again when a worker cannot read it (`lib/missions/worker.ts`) or dies while it reads it
  (`claim_mission_work_release`). The same holds for a coding task whose worker could not save its result because the
  project stood still while the mission ran on. The stall clock of the project still sees a run that brings nothing.
- **A late look changes nothing.** The upkeep and the mission worker read the same task. In a covered project a worker
  that read it before it was stopped or finished never sets it back to a task that waits
  (`save_project_development_dispatch`). Every project that is not covered keeps its earlier rules for both looks.
- **Its manager can decide.** Before a management session the server authenticates the checkpoint of a package whose
  size may need a correction. In a covered project it looks for none when the latest granted run left none
  (`authenticatedNativePackageCapacityCheckpoint` in lib/agents/development.ts).
- **Two runs of one dispatch.** GitHub can deliver a trigger late, so a dispatch can have two runs. Only the run that
  holds the grant brings the result. The server reads exactly that run, and when the database does not answer which one
  it is, the look ends without a result. A dispatch that is recorded as lost receives no grant any more, and a dispatch
  that received its grant is never recorded as lost.
- **What is lost.** The work after the last authenticated save is gone. Its calls stay counted against the plan, and a
  call that was never answered is settled at its full reservation ("A call whose outcome stayed unknown", section 6). A
  continuable stop goes on under the same decision with the next ordinal. A stop without a type, or a plan without a
  further run, needs a new decision, which the standing authorization gives like any other. After a run that leaves
  nothing it takes an hour before the next one can start. The second such run in a row stops the project like every
  failure that repeats (previous section), and the number of runs of every plan is bounded.

Tests: `tests/run-without-record-postgres.test.mjs`, `tests/run-without-record.test.mjs`,
`tests/native-run-without-record.test.mjs`, `tests/run-without-record-workflow.test.mjs`,
`tests/native-checkpoint-evidence.test.mjs`, `tests/delivery-upkeep-pass.test.mjs`,
`tests/development-dispatch-recovery.test.mjs`, `tests/native-package-capacity-checkpoint.test.mjs`.

## 4. The coding run

- `scripts/benchmark/native-run-policy.mjs` holds the run's named limits. The
  run reads the decided plan (rounds, calls and tokens per phase) and enforces
  it in the gateway.
- Order of work on resume: verify the saved candidate first, repair only what
  the verifier reported, review the exact commit that passed verification.
- **Each repair is a session of its own.** It starts with the requirements, the
  failure, its evidence and what earlier repairs of the same cause tried, not
  with the conversation that wrote the code. It can read every file and run
  every command that it needs. What a command or a model may answer is bounded
  (`shared-native-policy.mjs`), and so is the first request. Work starts with
  medium reasoning effort; a second repair of the same cause gets high effort.
- **Two repairs per cause, for the whole project.** A failure is named by its
  cause: the check, and what it reported without values that differ by
  occurrence. The count is in the checkpoint and in the project's row of failures, so no run,
  assignment, plan or restart starts it again (`repairsPerCause` and
  `unsolvedProblem` in `native-run-policy.mjs`). The second repair is told what
  the first one changed and has to take another way. When the cause is still
  there after it, the run ends with its checkpoint, and the project stops at once
  (`standsOnFailure`) with the cause and both attempts. What the complete suite
  finds counts for the repair before it. A repair after which the cause breaks
  fewer scenarios or places than ever before was not in vain, and a passed review
  settles every finding before it. The one further attempt after a release that
  changed the check, or after the owner's "continue", is recorded with its repairs,
  so a run that ended for another reason neither uses it up nor repeats it. A
  failure of the testing environment or of a provider is no repair and is never
  given to the developer.
- **What is due when.** Development is complete with working code and tests, and
  nothing of a deployment is asked for: its worker, its reviewers and the manager
  who evaluates the package are told that evidence only a deployment can give is
  no defect of this work, whoever asked for it (`phaseStandard` in
  `native-development-child.mjs`, `deliveryReviewPhase` in lib/missions/worker.ts,
  `evaluate_package` in lib/projects/organization.ts). The acceptance contract that
  those reviews and the final assessment check says the same
  (`PRODUCTION_EVIDENCE_RULE` in lib/projects/completion.ts); a check that only
  production can show is named as still open. The preview is judged in
  the deployed acceptance (section 7), production by the release (section 8). A
  reviewer that judged the whole outcome here rejected finished work for missing
  production records, and the repairs could only write documents about them.
- **A check is evidence, not the outcome.** Something that exists only so that a
  check finds it is a defect, also when the check passes (`functionStandard`). A
  plan may not ask for it either: a goal that a signed-out visitor cannot see is
  proven by its tests, and the browser contract covers existing behaviour near
  the change (`BROWSER_CONTRACT_RULE`). Writers and reviewers are told what the
  page check can operate (`controlStandard`), so that no control is reshaped to
  suit it.
- **Related tests during development, the complete suite once.** Every candidate
  passes typecheck, build and browser acceptance, and those test files of the
  suite that concern its change (`--scope related`, `relatedTests` in
  `scripts/project-regression.mjs`): what changed since the last commit of the
  run that passed, and the files that failed last. When the final review of a
  commit passed, the complete suite runs once on it (`--scope suite`, the
  checkpoint's next step is `complete`); a failure there is repaired like every
  other one. The `test` job repeats the related checks on a clean machine, and
  the release runs the full `ci` on the merged commit. Runs outside a delivery
  plan verify everything each time, as before.
- **The tests a project starts with are not the worker's to change.** New test
  files are free. A test file, or a file that runs the tests, that existed when
  the work started and was changed or removed is listed by the host from git
  (`native-test-changes.mjs`); the review passes only when the independent
  reviewer approves exactly this change by its id. Without that the worker is
  told to restore the file. The verifier refuses a candidate that recognizes its
  own check or switches a test off (`project-test-integrity.mjs`), and also runs
  the tests that a project named `*.spec.*`.
- **One review per candidate.** A verified candidate gets one independent review
  of exactly that commit; a second one of the same commit had nothing new to
  decide. After a repair the new commit is verified and reviewed again.
- **Reviewers start with a clean conversation,** as every repair does. A command that was repeated with the same output
  is shown to the model once (`withoutRepeatedOutputs`).
- **Progress is measured.** A repair that changed only documentation while the
  work is still rejected is no progress (`nativeProgressIdentity`). A reviewer
  words every review anew, so a text that differs is no progress either: three
  repairs in a row after which a candidate that passes the verifier is rejected
  again end the run as `no_progress`, unless other screenshots fail than before.
- **A new attempt goes on with the work of the one before it.** Its commit is
  still the verified baseline. Before its first worker starts, the host puts the
  files that the previous attempt of the project saved into the checkout
  (`continueEarlierAttempt` in `native-wip-recovery.mjs`), so finished work is
  corrected and never depends on a worker choosing to take it over.
- **A deployed page is judged once it has loaded.** Silence of its network is
  awaited for a few seconds and not required (`settleNetwork` in
  `project-browser-engine.mjs`): a live page may keep asking its server. What a
  closed `<details>` holds is not judged.
- The verifier describes every stage in `detail` (why it failed, was skipped or
  stayed inconclusive) and lists in `failures` what failed in it, up to 40
  entries: each type error, each failed test with its error and its place, each
  failed step, and each finding on the page and in its pictures with its remedy.
  Every failed stage reaches the repair worker
  (`native-verification-summary.mjs`; contract test
  `tests/native-verification-contract.test.mjs`), because every round that
  repairs only what the last lines of a log happened to say costs another
  verification. The text of a repair holds `repairFindingsLimit` characters and up
  to `structuredFailuresPerStage` entries of a stage: each failed stage has its
  share, what a short one does not need goes to the others, and what has no room
  is counted. A repair that follows a failed verification needs no review of
  its candidate, and its checkpoint is recoverable as such.
- A stage that failed is a conclusion, also when another stage stayed
  inconclusive: the candidate goes to repair with the finding, and the next
  verification looks at every stage again. Only a verification without any
  failed stage is an infrastructure stop, and its text names the stages that
  stayed open and why. A run outside a delivery plan (a provider trial, a
  benchmark arm) concludes nothing from a verification with an open stage.
- A verification starts when `verificationFloorSeconds` and
  `verificationStartMarginSeconds` are left before the run's deadline and is
  stopped at the deadline at the latest
  (`run_time_exhausted`); the next run starts with it and has all of its time.
  One run therefore holds several of them, one after each repair.
- A worker's own sandbox is not the verifier. Errors it reports in files outside
  the worker's write scope are never a reason to stop without repairing the
  worker's own files.
- A worker edits files with shell commands. The SDK's own `apply_patch` command
  must be on the worker's PATH: the SDK only puts it there when its state
  directory is outside its temporary directory, so every phase gives the SDK a
  temporary directory beside the worker's home (`nativeSdkEnvironment` in
  `shared-native-phase.mjs`). The real-SDK qualification writes an authorized
  file with that command inside the real container
  (`native-development-child-contained-probe.mjs`, source-write step). The
  worker is also told that any other way of writing a file is acceptable and
  that a missing editing tool is no reason to stop.
- **How the worker of a plan-governed run works** is one record,
  `NATIVE_WORKER` in `shared-native-policy.mjs`. The host passes it to the
  gateway bridge and tells the worker process with `KATIE_NATIVE_WORKER`; every
  other authority kind keeps the plain session. It exists because the first real
  runs of a new project wrote no file at all, each for another reason below.
  - *It reasons.* The SDK sends no reasoning effort for a model it has no data
    for, and the provider then lets the model answer without any reasoning. Every
    session states the effort.
  - *A reply has room.* The gateway sets the reply's limit: `replyTokens`,
    reasoning included, or what the request leaves of its 120,000 tokens, but
    never less than 4,096. With the provider's own count of the request nothing
    is added for reasoning that is handed back, because the count holds it
    already. A reply may take `replySeconds`; the host asks with `patientFetch`,
    because the built-in fetch gives up after five silent minutes.
  - *A busy provider does not end it.* A request that the provider refuses with 429
    (nothing was generated) is sent again after `pauses`, while its grant is live.
    After a 5xx or an answer that broke off it is not, because its usage is unknown:
    it keeps its reservation, and after the same pauses the round goes on with a new
    request, which has a reservation and a place in the round of its own. The run's
    log names the provider's code for such an answer where it gave one. The free
    count of a request is asked again after any failure of the moment.
  - *A command output reaches it.* 24,000 bytes instead of the SDK's 10,000 for
    an unknown model. When the conversation of a writing phase reaches
    `compactTokens`, the SDK replaces its older part by a summary, which costs
    one call. No notice may take the place of that summary, because it is all the
    session knows afterwards: of a conversation that is too long to be summarized
    the bridge leaves out the outputs of the oldest commands
    (`NATIVE_OUTPUT_LEFT_OUT_NOTICE`), because the SDK itself would begin with the
    request and the previous handoff, and a summary that was cut off is replaced by
    the sentence that tells a new session where the work is.
  - *It keeps what it has read.* The SDK's own request for that summary wants it
    concise. In the first real round that wrote code, four summaries kept a page or
    less, once a single sentence, and the worker read the same sources again after
    each of them: 43 of its 53 requests, and a third of the files written. The
    platform asks for a handoff instead (`NATIVE_HANDOFF_REQUEST`): the state of each
    file, the facts that were read with exact names and signatures, the rules, the
    checks and the next steps. It never has less room than `handoffTokens`. The worker is told that its conversation keeps only
    this handoff, that it finds the places it needs in a long file instead of reading
    it from beginning to end, and that it writes one part before it reads for the
    next. The rounds of `config/delivery-policy.json` hold the requests that this
    reading takes; the time of the run bounds a round that does not end.
  - *The approved request stays in view.* It stands in the prompt as long as a
    summary keeps the prompt whole (`promptRequestBytes`); a longer one is read
    from its file. A review is never summarized, because a summary keeps neither
    the screenshots nor the differences it judges.
  - *It works alone and with text.* The SDK's sub-agents are switched off: it
    offers them with models that no grant covers. A picture that the worker opens
    with the SDK's own tool is replaced by a sentence (`NATIVE_PICTURE_NOTICE`),
    because the refusal of such a request would end the round. The screenshots of
    a review are attached to its request as before.
  - *It is told how a turn ends*: a reply without a command ends it, and nobody
    reads a plan, a question or an offer.
- **A turn that ended before the work was done goes on**, at most
  `continuations` times in one phase instance and always inside its request and
  token cap; no additional plan round is taken.
  - A writing turn (implementation or repair) that leaves nothing to commit (no
    tracked change against the committed candidate and no untracked file) is told
    so in the same session, also against its own report
    (`NATIVE_UNCHANGED_FOLLOW_UP`). Only the approved paths count
    (`KATIE_NATIVE_WRITE_SCOPE`), because the host puts back what a turn or one
    of its checks left anywhere else. When it changes nothing again, the round
    starts anew in a new session, because the old one believes its report. After
    `unchangedTurns` of them the lifecycle stops the run for lack of progress. In
    a work tree that a run restored with unfinished work, a turn that changed
    nothing further is told so once, in its own session (`worktreeState`); what
    was restored is committed and verified in any case.
  - A reply that was cut off at its limit reaches the worker as a notice of the
    platform instead of half a command (`NATIVE_REPLY_CUT_NOTICE`). Its usage is
    settled, and the session goes on with shorter replies.
  - A conversation that has no room for another request is refused before
    anything is reserved. It reaches the worker as a notice as well
    (`NATIVE_CONVERSATION_FULL_NOTICE`), and the round goes on in a new session
    with the files as they are. A review starts anew with its screenshots.
  - A review that still ends with one of these two notices has no verdict and
    fails like any incomplete turn.
  Tests: `tests/native-worker-room.test.mjs` (with the real SDK in the gateway
  qualification, which also lets the real provider count the real first requests
  of the four phases), `tests/native-worker-editing.test.mjs`.
- A run whose candidate is identical to its baseline says so ("No file was
  changed"), and its stop carries that sentence. Before, it was reported as a
  violation of the approved scope that nobody had committed.
- A worker sees the same locked packages as the trusted verifier. The
  development workflow installs the SDK beside the locked dependencies
  without discarding the lockfile and fails if the manifest or the lockfile
  changed, so a check the worker runs in its checkout reports what the
  verifier will report. The worker is told so, and also that nothing can be
  installed during a run: an import that does not resolve is a defect of the
  importing file. It is told to run again the checks that failed before it
  ends a turn, where the earlier repair rounds are (commits of its checkout),
  and how many model requests its round allows.
- A reviewer may request changes only for a defect: a requirement of the
  request that the work does not meet, behaviour that is wrong or unsafe, or a
  change outside the approved scope. A screenshot fails only for a material
  visual failure (something the requirements call for is missing from the
  view in which they expect it, cut off, covered, or cannot be read or
  operated; or the screenshot contradicts a placement the requirements
  state). Placement, spacing and styling that the requirements do not state
  are the implementer's choice, and a regression is something that worked or
  met a requirement in the prior candidate and no longer does; content that
  moved is a difference. Without this standard a review does not converge:
  every repair moves something and the next review rejects the move. The
  reviewer of the deployed result is held to the same words.
  Tests: `tests/native-review-standard.test.mjs`.
- A writing round (implementation or repair) of a plan-governed run that
  reaches its call or token cap ends as a finished turn. The gateway bridge
  answers the next request itself with a fixed notice
  (`NATIVE_ROUND_END_NOTICE`): no provider is called, nothing is reserved or
  charged, the cap on provider calls holds exactly. No further turn follows. The
  lifecycle then commits and verifies what the round changed and continues with
  the plan's next round. A review that reaches its cap has no verdict and still stops the run
  (`plan_exhausted`), as does every run without a delivery plan.
  Tests: `tests/native-round-end.test.mjs` (with the real SDK in the gateway
  qualification).
- A changed file outside the approved paths does not end a plan-governed run.
  While a turn still writes, the checkpointer leaves such a file, and every
  symbolic link, out of the saved work and never reads it. After every writing
  turn, and before its work is saved, the trusted scope tool puts back exactly
  the changes its own check refuses (`project-scope.mjs --discard-refused`):
  new files are removed, committed files return to the last commit. The
  diagnostics list what was put back (`discarded`), and the next repair turn
  is told. The checkpoint and the commit still pass the unchanged scope check,
  so nothing outside the scope is ever saved, committed or pushed.
  A new folder outside that is a Git repository of its own becomes an ordinary
  folder first and is removed like any other. The trusted host never looks into
  such a repository while it exists, because its settings can name programs.
  New files that the candidate's own tests leave in the workspace are removed
  when the verification ends, inside and outside the approved paths.
  A few changes still end the run, and the next one starts from its last save:
  a hard link outside to a file inside, a name that is not UTF-8 or that Git
  refuses, a new file nobody may read, a committed file replaced by a pipe,
  attributes that ask for another encoding, a repository inside the approved
  paths, and more files than the time limit of the scope tool allows.
  Tests: `tests/project-scope.test.mjs`,
  `tests/native-run-without-record.test.mjs`.
- A save of a plan-governed run is accepted only when the next host can restore
  it: the changes since the task's original commit hold at most 200 paths and
  4 MB, and no path holds a control character or a backslash. A save that
  exceeds this ends the run with its last good save as the record. Without this
  rule the refused save would stay the position of the task.
  Tests: `tests/native-wip-checkpoint.test.mjs`.
- The gateway asks the database before every model call whether the grant is live, and reserves the call. A question
  without an answer is asked again twice, after two and four seconds. When it stays unanswered, or when the reservation
  is not answered, no call is made. The worker of a delivery plan then asks with a new request after its pauses
  (`NATIVE_WORKER.pauses`), and when these are used up, or without them, the run stops as an interruption
  (`infrastructure`), so its plan goes on. Only an answer ends the authority: the grant is not live, or the reservation
  is refused (`scope_or_authority`). A reservation without an answer may exist. It stays counted, it is never asked for
  twice, and it is settled like every call whose outcome stayed unknown (section 6). The settlement of a reply is asked
  again after the same pauses: the reply is paid for, and the same settlement always gives the same answer.
  Tests: `tests/benchmark-authenticated-native-gateway.test.mjs`.
- A run that ends in order writes a typed stop to its completion receipt.
  Checkpoint evidence is stored durably (`developer_checkpoint_evidence`) so
  that a later decision does not depend on a workflow artifact that expires. A
  run that could not end in order is covered in section 3, "A granted run that
  leaves no record".
- The screenshots of a saved candidate can be missing: a host that was killed
  never uploaded them, and every artifact expires. A run of a delivery plan
  then goes on without them and logs `NATIVE_SCREENSHOTS_NOT_RESTORED`. It
  verifies the restored candidate again before any model call, and that
  takes new pictures. Only the comparison with an earlier candidate is lost.
  Every other kind of run still stops.
- Two regimes, never mixed. A run of an ordinary development task is
  plan-gated: its approval must carry an enforceable delivery plan and the
  database must guarantee it before any grant. In every database that has
  `developer_delivery_capacity` an approval without such a plan never starts
  (the dispatch claim refuses it, and so does the host). The earlier forecast
  rules (pause at a forecast shortage, review before every repair) remain only
  for the other authority kinds (historical benchmark arms, Task 4A, provider
  execution) and for a database from before delivery plans, which answers
  that the capacity function does not exist; the historical qualification
  fixtures are such databases. A plan-gated run never pauses on a forecast.

## 5. Verification that a person can perceive the result

- The trusted verifier (`scripts/project-ci.mjs`) runs every stage and writes
  `project-verification.json`: game model, typecheck, repository gate, browser
  scenarios, visual review inputs. A stage is `passed`, `failed`,
  `inconclusive` (the verifier's own environment) or `skipped`.
  Inconclusive is never a candidate failure and never a pass. A stage of the
  candidate's own commands that does not end within its limit has failed.
- What ends the verifier outside its stages (a full disk, an installation that
  failed), a sandbox that does not start and a browser that does not start say
  nothing about the candidate: the program ends with 3, and the run stops as
  infrastructure without a repair. Exit code 1 means that a stage, or the
  comparison of the dependency manifests, has rejected the candidate. What the
  scenarios have found on the page stays found when the check breaks off later.
- The repository gate runs step by step (`scripts/project-regression.mjs`). Its
  regression suite runs in several sandboxes at a time, one for each processor of
  the machine as far as its memory has 3 GB for each of them. Every test file has a sandbox of its own, with its own network,
  processes and `/tmp`, over a clean copy of the commit that is used once: what
  another file has written or changed never answers in its place, and a file
  that changes tracked files (other than the pictures in `test-artifacts`) has
  failed. The files are those of the commit, and the candidate's own runner has
  to know the same ones. A tree whose gate or runner is another one keeps its own
  gate as one command under `gateMs`. `KATIE_VERIFIER_LANES` sets the number of
  sandboxes for a verifier that is started with it; a coding run does not pass it
  on.
- A file that fails beside others is run again alone, and only that counts. A
  file that does not end within its time has failed, also when it has stopped its
  own runner. The end of the time of the whole suite (`VERIFIER_LIMITS.suiteMs`)
  is inconclusive; once a file has failed, enough of that time is kept free to
  repeat at least one failure (`REGRESSION.answerMs`), so that files that hang
  always get an answer with their names. A test in
  `tests/project-verification-stages.test.mjs` says when the suite outgrows its
  time.
- A test that fails in the same way on the commit the project started from is not
  a failure of the candidate. A file that has failed alone runs once more over
  that commit, and only the tests that do not fail there count. The others are
  listed as platform findings (`fails-before-this-project`): a test that cannot
  pass in the sandbox, or that was broken before, would otherwise stop every
  project for good, because no repair of the candidate can end it. Nothing is
  released on this ground: the repository's own complete `ci` has to pass for the
  integrated commit. A start commit that gives no answer excuses nothing.
- Every element the contract's scenarios read or operate is measured on
  rendered pixels in every profile (`scripts/project-perception.mjs`): legible
  text, a visible boundary or enough contrasting paint, target size, not
  covered, not clipped. Failures state the measured and the required value and
  a one-sentence remedy.
- Text contrast follows WCAG: the colour specified for the text against the
  backdrop actually rendered behind every glyph pixel, so the result does not
  depend on how a font is anti-aliased. The specified colour is used only when
  the picture confirms it (one plain fill, no filter, blend, mask, clipped
  background, SVG paint, generated content or form value, and the best covered
  glyph pixels are the backdrop moved towards that fill, read per colour
  channel so that grayscale and sub-pixel anti-aliasing give the same answer);
  otherwise the glyph pixels themselves are measured as before.
- Findings that belong to the host application's shared chrome are separated
  by rendering a path that does not exist on the same origin: only findings
  reproduced one for one there are listed as platform findings instead of
  candidate failures. Findings on contract targets are never excused.
- The deployed build is checked with the same engine, incrementally (see
  section 7).

## 6. Exceptions and waiting on the owner

- `project_org_supersede_exceptions` closes exceptions that a later event has
  overtaken (a newer dispatch, a decided proposal, a resolved cause) and records
  why. It runs after a dispatch claim and before a proposal is sized.
- Time spent waiting for the owner does not count against stall limits
  (`project_waiting_on_owner`, `project_owner_wait_ended_at`).
- A covered project waits the same way for the next step of a coding run that ended (`project_delivery_step_owed`,
  supabase/migrations/20261222100200_delivery_next_step.sql). The upkeep owes that step: it continues the task under
  its plan, or proposes a new plan that the standing authorization decides. Until then the project worker does not
  claim the project, its stall clock stands still, and the package stays with its worker. Without the wait one failed
  request, a deployment still under way or a planned pause in the minute a result was read handed the package to its
  manager, who can do nothing about any of them. The wait ends, and the responsible manager decides, when one of these
  is true:
  - the upkeep recorded that only the manager can decide (`handOver` of the impediment; `managerDecides` in
    lib/projects/delivery-impediments.ts names those answers: trying the same step again would give the same one). This
    counts only for a task that holds saved work: without any, another attempt of the package is the same step again
    (section 3);
  - the step failed for eight hours for another reason than a deployment that is not finished
    (`release_unqualified`, `standing_release_unqualified`). What was recorded before the newest approval was
    dispatched is over: that dispatch was the step it was about, and the time counts from there;
  - two hours passed since the last sign of the upkeep: the stop itself, the time of its next announced attempt, or the
    end of a planned pause.

  Nothing waits here for a task whose newest approval was revoked, for a project without a standing authorization, or
  for a package that already left `running`. A plan that is decided after the manager was asked still revives the
  package (section 3). An offer that nobody decided is no reason to wait in a covered project: it stays behind whenever
  a run went on under its plan, and it is valid for a week.
- A step that failed because another pass or the worker was faster is no impediment. When the task goes on (its dispatch
  is on its way, or its newest approval can still be claimed), nothing is owed to it and nothing is recorded.
- An impediment is tried again after the delay it records. One that ends with a deployment is tried again as soon as
  production runs the head of `main`. A standing authorization that cannot be read is neither "covered" nor "not
  covered": the pass leaves the task alone and records nothing against its state.
- A covered project does not wait for its financial authority or its scope
  approval at all (section 2, "A new project on the standing authorization").

### A management session that fails

A management mission decides what a project does next (evaluate the package,
resolve exceptions, commission the next step). When one ends without a decision:

- **The request.** A provider accepts the JSON-object output mode only when the
  input messages mention JSON; the output contract in the instructions does not
  count. Every mission request that selects that mode is built through
  `jsonObjectInput` (`lib/missions/json-object-input.ts`), which restates the
  transport in the input unless the input already names it. Token counting and
  inference use the same built request.
- **The reservation.** A request the provider refuses before inference releases
  its reservation, so the other eligible models can be admitted.
  `rejectedBeforeInference` recognizes the refusal by HTTP status and by the
  provider's `code` or `type` (an HTTP 400 `invalid_request_error` has a null
  code). Timeouts, 5xx and incomplete responses keep their reservation.
- **The retry.** `project_org_schedule_hierarchy` gives a failed session one
  retry before it escalates (the root manager: before it blocks the project).
  The bound counts consecutive failures: sessions that failed after the
  manager's latest completed session (`project_management_failures_since`).
  Failures a manager has long recovered from no longer use up the retry.
- **The way back.** A project covered by a standing authorization returns to
  running by itself after the stops named below, and after no other. Once per
  scheduler pass `project_standing_resume_due` offers every blocked covered
  project to `project_standing_resume`, which names the stop from what stopped
  the project, waits five minutes for the first round and twice as long for each
  further round, up to an hour, and records the round with its name and release
  (`standing_management_retry` for the two management stops,
  `standing_project_retry` for the others). A project without a standing
  authorization stays blocked for its owner, as before. The named stops of a
  negative outcome (below) are resumed differently: `management_unchanged` at
  once when its recorded project state changes and otherwise by the same
  rounds; every other one only when its recorded project state changes, never
  by the rounds alone.
- **A stop that comes back unchanged is held.** When the same stop follows a
  round, or a third round brought no progress, no further round starts
  (`project_hold_failure`, "The same failure twice" above). The next one needs a
  changed condition: a release that changed the step (the server attests the
  changed files, `StandingChanges`), a saved project state that changed while it
  stood still, or the owner's word. That a mission started is no progress; a
  round without a recorded release is followed by one that records it; evidence
  is measured first, and another size is another condition. `start_capacity`, `usage_over_reservation`
  and `plan_refused` keep their own measured conditions.

  | Stop | What stopped the project | What the resume does |
  |---|---|---|
  | `management_retry_bound` | a management session failed inside its retry bound | returns the project to running; the scheduler retries inside the same bound |
  | `management_evidence` | the manager's evidence did not fit its input limit | asks the server for a measurement first (below) |
  | `start_capacity` | the text of a start, or of the plan it comes from, was longer than a fixed limit | asks the server for a measurement first ("A plan or a start that is too large" below) |
  | `coordination_error` | the project worker recorded a coordination error | returns the project to running |
  | `no_progress` | the progress watchdog | returns the project to running; the watchdog starts again |
  | `plan_refused` | whatever stopped a project whose plan mission ended without an approval, or that waits for the next version of its plan | returns the project to running; the next version follows ("A plan that its review refuses" below) |
  | `usage_over_reservation` | a call used more than it had reserved while the project was running | returns the project to running while its recorded exposure is inside its recorded ceiling; above it the stop stays |

- **A usage stop records what it replaced.** The settlement of a call stops
  its project whatever the project was doing, also a project its owner had
  paused or stopped, or one that had failed. The settlement now records what it
  replaced (`usage_stop` with the previous status and detail, once per stop).
  The resume acts only when that record says the project was running, and
  counts its delay and the time given back to the waiting mission from the
  record. When the record says the settlement replaced an earlier stop, that
  stop is put back (`usage_stop_lifted`) and is decided by its own rule;
  nothing is started by the usage rule. A usage stop that replaced a paused,
  stopped or failed project, or one without a record, stays for the owner.
- **Evidence that does not fit.** This failure is deterministic, so a blind
  retry cannot change it. The database asks for a measurement (`attest`); the
  server assembles the evidence the failed session would have now, with the
  assembler a session uses and without a model call
  (`preflightManagementContext`), and only a measurement that fits is passed
  back. The database then makes the scheduler's own transition for a failed
  session: the same manager decides again about the mission the session was
  for. In every phase after scope approval the specification that the approved
  scope replaced is carried as a short reference, and as a last resort long
  results of finished assignments of finished missions are carried as
  references (source, hash, size and opening); nothing current is shortened.
  Only a plan that is still being revised follows them, before the project
  would stop ("A plan that its review refuses" below).
- **The window of a waiting mission.** A lifecycle mission has a fixed window.
  A project stop suspends it: at the resume the mission that was active, or the
  one a management session was deciding about, gets back the time the stop
  took, never past the project deadline (`mission_window_restored`). A mission
  that had expired before the stop, or in which work failed, is not restored.
- **A call whose outcome stayed unknown.** A call left `uncertain` keeps its
  whole reservation and is never settled; one such call makes closure
  impossible. For a covered project a call that has no provider receipt and no
  ledger projection after one hour is settled at the full reservation it holds.
  The call's receipt stays empty, because a receipt is proof of a provider
  response and there is none; the settlement and its basis are a project event
  (`unknown_call_settled`, `settlement: reservation_retained`). Nothing is
  released. Since 20261222085000 the same holds, where usage is a record only
  (`project_usage_metered`), for two more calls that refused every later coding
  run, coding task and write-up and the closing of the project: one with a row
  in the coding account, which is settled with it at the same reservation, and
  one that nobody marked, because the process that made it ended. Both wait
  until nobody can report the call any more (`project_call_abandoned`: its
  coding run is over, or the worker that made it no longer holds the job). A
  provider trial and a benchmark project still need the provider's receipt.
- **The same coordination error twice.** Two identical coordination errors end
  a project as `failed`, which nothing resumes. A covered project is stopped
  instead, with the full text of the error, and retried as above.
- **A refused contract says what was over.** When PostgreSQL refuses one
  assignment contract for capacity, the server measures the same quantities
  (contract text plus declared inventory against the context limit, estimate
  against tokens, estimate and deadline against the time left) and records the
  field, the value and the limit with the refusal
  (`smartAssignmentCapacityFields`), so the next decision corrects a number
  instead of guessing. The evidence also states how much of the context limit
  the contract text needs (`contractTextReserveChars`, `inventoryCeilingChars`).
- **The mission count.** A project's approved mission count stays recorded and
  counted. For a project covered by a standing authorization it does not stop
  the next management decision, and where usage is a record only
  (`project_usage_metered`) it does not stop the next milestone either.

### A plan or a start that is too large

The texts that a phase start carries have fixed limits. Their sizes are measured
while the plan can still change (`20261222110000_start_capacity.sql`,
`lib/projects/start-capacity.ts`). No limit is raised for a plan, and no
requirement is removed to make it fit.

| Size | Limit | What it holds |
|---|---|---|
| `development.objective` | 12,000 characters, or less when an agent of the mission accepts less | the original outcome, the strategy of the Project Director and the package |
| `development.evidence` | 30,000 characters | the approved milestone and the findings of a repair; for a game also its contract, or its hash where a copy is too large |
| `development.input` | 16,000 characters, or less when the coding agent accepts less | the objective and the instruction of the coding assignment |
| `development.marker` | 32,000 bytes | the paths, the browser contract and the game contract that the coding workflow reads from its request, compressed where they are larger |
| `assessment.objective` | 12,000 characters, or less when an agent of the mission accepts less | the original outcome, the strategy of the Project Director and all requirements |
| `assessment.evidence` | 24,000 characters for a plan, 29,000 for the finished work | the final browser contract and the receipts of the finished work; for a game also its rules |

- **The size of a plan.** A plan without a game has at most 20,000 characters, a
  game plan 40,000 (`validateProjectPlan`). A milestone contract that equals the
  final contract counts once (`specificationView`), and the writer gets its
  saved draft back in the same short form. The refusal of a plan without a game
  states the measured number. A plan with a null character or half of a
  surrogate pair is refused with the reason, because PostgreSQL stores neither.
  Where usage is only recorded, the writer of a plan without a game has room for
  12,000 output tokens, or for what its stage has left, but never less than
  6,000. Where usage is a limit it asks for 6,000, as before.
- **Refused paths and scenarios are named, all at once.** A writer has few drafts,
  and a rule that names no place is answered with the same mistake again. The
  refusal of a plan therefore lists every entry of `allowedPaths` and every
  browser scenario that has to change, quoted and with the rule of each
  (`validateProjectPlan`). The writer reads 2,000 characters of a refusal: both
  rules are always in them, and names that find no room are counted. Before its
  first draft it hears both rules, whether or not the repository could be read
  (`specificationPhaseRule`). Recovery does not take the names for a reason: a
  scenario about a wrong password is no missing permission.
- **When a size is measured.** The mission worker measures every draft of a
  plan before its review is paid for: a new draft, a saved draft and a
  composition that was taken over from an earlier mission. The project worker
  measures the reviewed plan before it is offered for approval, and the
  database stores no plan without a measurement that fits. A management session
  that sends a `plan` or a `commission_package` command which makes a later
  start too large is refused with the numbers. When several packages of one
  decision are too large, or name files that no coding run accepts, one refusal
  names each with the number of its command.
  Every start is measured once more directly before it is made.
- **One increment.** One package carries the whole approved contract of a
  project with a management organization, so its plan has one coding milestone.
  The writer is told so. A valid plan in several cumulative milestones is saved
  as that one increment (`singleIncrement`): their instructions in their order,
  and the final contract, which the last milestone carries anyway. When the
  instructions together are longer than one instruction may be, nothing is
  dropped: the plan goes back to its writer with the size and the limit. A plan
  is measured in the form in which it is saved. A project that is not covered
  keeps its milestones.
- **Room for what comes later.** A plan is measured with room for what its
  starts gain after the approval: the package with its instruction and paths,
  the findings of a repair and the receipts of the finished work
  (`START_RESERVE`). A draft also leaves 1,000 characters for a project text that
  grows. The reviewed plan, its approval and a resume are measured with the
  project text as it is.
- **What the writer gets.** The objective of a specification assignment states
  the limits beforehand, when its own start has room for that text. A valid
  draft that does not fit goes back to its writer with the measured sizes: each
  name, its size, its limit, the excess and the milestone. It counts as one of
  the three drafts of a specification assignment, and every further draft needs
  its own admission. A call that fails for a passing reason after such a draft
  is tried again within the same three attempts. The saved draft is measured
  again before each request. A draft that fits by then goes to its review
  without a model call; otherwise the request states current numbers. When the
  request has no room for the saved draft, it still carries the numbers.
- **When no draft is left.** The assignment fails with a text that starts with
  `Start capacity exceeded: ` and the sizes. When its last attempt ended for
  another cause, that cause follows the sizes (`Last attempt: `). In a covered
  project the next version of the plan follows, and its writer gets the last
  draft with its sizes ("A plan that its review refuses is revised" below). In
  every other project its manager can give it one rerun, as for every failed
  lifecycle job.
- **The stop.** A start that does not fit is one named stop, `start_capacity`,
  and so is a reviewed plan that no longer fits when it is stored. A project
  without a standing authorization stays blocked for its owner. A covered
  project goes on by itself: such a plan gets its next version, and a start
  goes on as the next point says.
- **A start is measured first.** The database asks for a measurement,
  at most once an hour while the project is held. The server composes the plan
  or the start again and measures it, and the database measures its own part.
  The project returns to running when everything fits. Otherwise it stays held,
  and every hold is recorded with its numbers. A measurement that was already
  tried is not tried again. The build of the server is part of it, so a new
  build that leaves more room for the text lifts the stop by itself.
- **A start that is composed only when it is made.** The server cannot measure a
  research, a specification or an assessment start beforehand. Its stop is
  lifted once for each build of the server and held otherwise. Two parts of
  such a start have a limit of their own: the predecessor of a follow-up project
  24,000 characters, and the evidence of the finished work 29,000. A part above
  it is the same stop with its size. No text in it is ever cut.
- **The predecessor of a follow-up project.** The start of a research and of a
  specification takes the longest form of the delivered project that it has room
  for (`projectFollowupPlanningEvidence`). The complete record comes first. A
  shorter form leaves out what stands elsewhere, and says so in `shorterForm`:
  the texts that the new project states itself, the checks and screens that
  passed and the prose of the finished review; then the steps of the engine
  scenarios of a game; at last the steps of the browser scenarios. Every
  requirement, rule, allowed path and scenario name stands in every form.
- **A size that cannot be measured.** This happens when the database does not
  answer or does not have the measuring function yet. It decides nothing. The
  assignment waits with its complete draft (`waiting_external`), uses no
  attempt and measures again after a minute. The writer is told nothing,
  because nothing is known against the draft. The window of the mission and the
  progress watchdog limit the wait. No plan is offered for approval and nothing
  is started on an unknown size.
- **What a coding start holds.** Every coding start cites its plan, with a game
  or without one, so its size does not grow with the plan. Its objective names
  the saved records and repeats nothing of them; the package names its milestone
  by index and by the hash of its browser contract.
  `projectEvidence.approvedMilestone` holds the title and the instruction of the
  milestone, all requirements, the allowed paths, the hash of the browser
  contract with the names of its scenarios, the verified commit the run starts
  from and the findings of a repair. For a project without a game it also holds
  the summary of the plan; a game stands beside it (`gameContract`). The exact
  browser contract is bound at `project_runs.binding.contract`.
- **Who reads the plan.** Every request that is built from a coding start reads
  the approved plan itself and compares the hash (`developmentRequestEvidence`):
  the cited game, and the browser contract of a milestone without a game. A
  difference, or any other form of the contract, fails the assignment. The coding
  run reads the original outcome, the milestone and the findings of a repair from
  the same records (`getDevelopmentProjectContext`). A start that holds its
  complete milestone in the objective is read as it is.
- **The findings of a repair.** They stand in the evidence of the coding start,
  whole and in their order, in at most 6,000 characters (`packFindings`). The
  text counts the findings that it does not show and says how each of them
  begins, so the coder knows every check that failed. When no whole finding has
  room beside all beginnings, it only counts them. When none fits whole at all,
  it shows the beginning of the shortest one. A repair never stops for the
  length of a finding.
- **A game that is too large to copy.** The evidence of a coding start holds a
  copy of the approved game contract while the whole evidence has at most 29,000
  characters. A larger one names the source of the contract and its hash
  (`storedGameEvidence`).
- **The report and its review.** The request of the reviewer holds 96,000
  characters and always the complete contract. The request of the writer holds
  48,000. Where the complete contract does not fit there, it states the number
  of the steps instead of the steps. A game leaves out the steps of the engine
  scenarios first, then those of the browser scenarios as well, and where that
  does not fit either, everything but the hash; it says so in
  `gameContractNote`. A project without a game leaves out the steps of the
  browser contract and says so in `browserContractNote`. A receipt that the
  evidence holds twice is replaced by a reference
  (`lib/missions/development-package-evidence.ts`). A report that its reviewer
  returned carries the findings as well. Its next version is requested in the
  same way, and only where no shorter form fits 48,000 characters with the
  complete contract, in the room of the review (`missionInputLimit`).
- **What a manager decides on.** A management decision reads the record of the
  work: who did it, on which commit, what was run, the receipts, the independent
  review with all its checks and findings, the contracts and the open
  exceptions. The changed lines are not part of it, whatever the size of the
  project: their number of characters is stated (`patchCharacters`), the lines
  are in the pull request and in the evidence of the independent reviewer. The
  result a package keeps is named where the evidence already holds it
  (`lib/projects/management-context.ts`). Above 48,000 characters a repeated
  value is stated once and referenced. Where that does not fit 96,000 characters
  either, one rule makes room: bodies are named by their durable source, SHA-256,
  size and opening, one at a time and only until the rest fits. First come results
  of finished earlier missions, then copies of what a worker was given (its
  order, the source of a pending mission, milestones other than the current
  one), then delivered text and file lists, which the reviewer reads complete.
  Contracts, open exceptions, verdicts, checks, findings of current work,
  receipts and details are never named this way; only if those alone do not fit,
  the decision stops. Until 2026-12-28 there were four layers of compression
  instead. They removed repetition, so none of them could make room for a larger
  change, and a project whose coded work had passed its review stopped there.
- **A package is judged before its deployment.** Every stage prompt that asks a
  manager to evaluate a package states the same rule (`PACKAGE_STAGE_RULE` in
  `lib/projects/completion.ts`): what only a deployment can prove stays open and
  is no reason to reject the attempt.
- **The final assessment.** A plan is admitted when its final browser contract,
  the rules of its game and an allowance for the receipts take at most 24,000
  characters. The evidence of the finished work may take 29,000
  (`projectAssessmentEvidence`); the excerpts of the source give way to the
  receipts. Above 24,000 the evidence cites the saved visual review of the
  finished work instead of repeating it (`visualReviewRef`), and the newest run
  of each phase and milestone stands for the earlier ones
  (`earlierRunsNotShown` counts them). Where the evidence would still have more
  than 29,000, the checks that passed on the deployed page stand for the same
  checks of the pull request, and `projectAcceptance` says so. A plan that is
  admitted can therefore be assessed, however long the names of its checks are.
  Every request of the assessment reads the cited review again. The request for
  the report leaves out the excerpts of the source where it has no room for them,
  then the steps of the browser contract and at last what the review says about
  each screen (`receiptsNote`). The independent review shows everything.
- **One marker.** Both dispatches write the project marker of the coding
  request with `projectMarkerContext`, and the plan is measured with the same
  function, so the measured size is the size of the marker. The dispatch of an
  organization's package compresses a marker whose JSON has more than 32,000
  bytes (`scripts/project-context.mjs`); a smaller one stays as it was. A project
  without an organization and a provider trial keep the plain form, because
  their coding agent reads the request itself, and are measured with it.
- **What a coding run accepts is accepted.** A coding run reads the marker with
  rules of its own. The plan is checked with the same rules for its browser
  contracts (`validateProjectPlan`), and the files of a package with the same
  rules for its paths (`packageStartCapacity`), so a text or a file list that no
  run could start with goes back to its writer or its manager at once.
- **The coding agent gets its complete request.** The coding tool shows its model
  only the first and the last 5,000 bytes of a longer command output. The prompt
  of every worker and reviewer therefore ends with the request itself
  (`nativePromptRequest`). A request that still holds its encoded marker is read
  from its file.

### An assignment that is refused does not stop the queue

The claim takes the oldest ready assignment of all missions and sets it
running. For a project organization that is where the assignment is admitted
against its contract, and a refusal is raised there (the contract or the
worker's time ran out, the estimate no longer fits the window, the contract has
no assignment left). The refusal used to end the whole claim. The same
assignment was the oldest candidate on the next pass, so no assignment of any
mission, project or conversation was claimed until its project stopped.

A refusal now ends the claim of that one assignment
(`20261220050000_claim_admission_isolation.sql`). No admission rule is changed
and the assignment is not admitted: it stays queued with its attempts, is
offered again after five minutes, and the refusal is recorded for its project
(`assignment_admission_refused`, once per reason and hour). The claim continues
with the next ready assignment in the same call. In the worker, a claim that
fails after other assignments were claimed in the same pass no longer strands
them: they run, and the failure is logged.

This applies to every mission, covered by a standing authorization or not. It
does not make the refused assignment run. Its project waits until the contract
can admit it again or the progress watchdog stops the project.

### A worker serves several projects

A saved team allows each worker a number of active tasks, usually one, and the
same worker often serves several projects. The count of its open work
(`active_managed_work`) covered all of them, so a coding run of one project kept
the plan and the code of every other project with that worker waiting for hours.

The open work of a covered project now counts within that project only
(`20261222110800_worker_serves_every_project.sql`): nothing else keeps it waiting,
and it keeps nothing else waiting. Within one project a worker still does one
thing at a time. Projects whose usage is limited, missions without a project and
tasks started by hand are counted together as before. A task that is open already
is never stopped by another project, so a coding run is looked at until it ends.
Two coding runs never share anything they write: each has its own task, branch,
grant and workflow group.

Since the coding runs of several projects can now be open at the same time, work is
taken in the order in which it became due
(`20261222110950_due_work_takes_turns.sql`). The mission worker takes at most three
pieces every minute, and it took the oldest assignment first: an open coding run is
looked at again a minute after every look, for hours, so six of them left no place
for the later steps of any other project. Work whose worker died is due again from
then on, behind the work that became due before
(`20261222110960_work_of_a_dead_worker_takes_its_turn.sql`).

### A negative outcome goes to its manager

A verified negative outcome used to stop an organization project, or to repeat
without end: a failed final assessment or deployed check asked for a repair of a
package that was still accepted, a repair had no assignment left on its role
contracts, a failed lifecycle job or a lifecycle window that ran out had no
lawful decision, a refused contracted job was set aside without anyone being
told, and a manager whose decisions changed nothing was asked again on every
pass. Now each outcome goes to the manager responsible for the work, with one
bounded decision within what the work already authorises
(`20261220070000_negative_outcomes_reach_manager.sql`). No limit is raised:
package attempts, the completion limit, contract and package tokens, cumulative
token checks, the repair cycle limit, the identical-findings rule, the lease
fences and the two-failure management bound stay as they are, and usage stays
reserved, metered, settled and recorded. (Since 20261222085000 the token checks
named here and below bound only a project whose usage is not merely recorded:
"Usage of a covered project is a record" above.)

| Event | Who decides | Bounded options | When nothing bounded remains | Way back |
|---|---|---|---|---|
| The final assessment of the verified head fails | the manager of the accepted package that carries that head, in every organization shape | one `repair_package` of that package | named stop `repair_unavailable`, before any session | a change of the recorded project state, or of the limit that stopped it |
| The deployed browser check of the verified head fails | the same manager | the same | the same | the same |
| A targeted repair leaves the same findings | nobody: no identical repair is started | none | named stop `repair_identical_findings` once the manager's repair decision is recorded (covered projects; a failure otherwise); a reopened final package stops with `repair_unavailable` before any session | a change of the recorded project state |
| A failed research, specification or assessment job with every call settled | the manager of its contract, once | one rerun through the governed resource amendment | named stop `lifecycle_job_failed`, before any session | a change of the recorded project state |
| A failed lifecycle job that its own resources stopped: a model request refused at admission with its measured shortfall, or a research job stopped by its own SMART token authority or an unverified management model before any call | the manager of its contract | the existing resource correction through the governed resource amendment | named stop `lifecycle_job_failed`, before any session | a change of the recorded project state; where usage is a record, also once by itself when only a recorded figure had refused the job |
| A lifecycle mission stopped only by its own window | the manager of its unexecuted work | governed commissioning, which reopens the mission | the stop stays as before | the manager's next session |
| A package's coding task that cannot be prepared or sent, in a covered project (another one stops and tells its owner what is missing): its preparation failed for a reason that does not pass, or its saved input, identity or authority does not match (`development_dispatch_recovery_blocked` with `managerDecides`) | the manager of the package, while the project runs, its scope is approved and the manager is active | the package's own decisions: its next attempt, or a report of what prevents it | the rule above for a package without a bounded repair | the manager's decision. For every other mission the project stops as before |
| Lifecycle work whose assignment no deadline within its reporting line (its worker, its manager and every node above them, a node past its own deadline included) and the project can hold | nobody: it is offered to no manager, work yet to run is not claimed, and its line is not reactivated. When it is the time of a worker of a covered project, the phase starts again with the present workers instead (`phase_started_again`) | none | named stop `window_unavailable`, before any session | a change of the recorded project state |
| A contracted job refused for its SMART authority | the manager of the contract | the existing contract correction | the refusal stays as before | the manager's next session |
| A lifecycle outcome above that a manager decides, while a node of the work's reporting line (its worker, its manager or a node above them) was already accepted | that manager, once the scheduler reactivates the line within the work's deadlines (`organization_reporting_line_reactivated`) | as for an active line | as for an active line | as for an active line |
| Contracted lifecycle work yet to run, while a node of its reporting line was already accepted | nobody: its claim reactivates the line before admitting it (`organization_reporting_line_reactivated`, reason `claimed_assignment`), and the work runs within its contract | its contract | named stop `window_unavailable` when no deadline can hold it; while its manager's sessions have failed twice and the parent the release escalated to is active with its decision open, the claim waits for that decision | a change of the recorded project state; the parent's decision |
| A management session that changed nothing | the same manager, once something changes | as before | named stop `management_unchanged` | a change of the recorded project state or an owner action; with standing authorization also the recovery interval |
| The final verified binding is missing | nobody | none | named stop `final_binding_missing` | a change of the recorded project state |

- **The failure is verified, then the package is reopened.** The scheduler
  reopens a failed final assessment itself, before any other decision and in
  every organization shape (`project_org_schedule_before_director_recovery`);
  the project worker asks for a failed deployed check. Either way the database
  derives the findings from the stored record (`project_org_independent_failure`):
  the failed checks of the latest completed independent review of the blocked
  assessment of the verified head (`id: evidence`), after a development run of
  that head under the approved scope and with no failed job; or one finding per
  approved scenario whose stored deployed result failed in
  `deployed_acceptance_units` for the verified head and the deployed candidate,
  with every scenario of every profile stored (a failed rendered capture is
  reported on the first scenario, as the check reports it). Each finding is at
  most 2000 characters, at most 20 of them. The one accepted package that
  carries the verified head becomes `rejected` with the findings and an
  `independentFailure` record, its manager is asked, and
  `package_reopened_by_independent_failure` is recorded; the Project Director is
  not asked about it. The manager's session is bounded by the remaining
  authority of its whole reporting line, so the manager and each node above it
  that is accepted, or active with acceptance evidence or a component
  submission, become active without them (`reactivated` in the record lists
  each node with its kind, prior status and whether a submission was cleared);
  each parent accepts its component again only after a new submission. When no
  single accepted package carries the head, or a deployed check the worker
  reports cannot be verified against its stored result, nothing is reopened:
  the limit is recorded once (`package_repair_unavailable`) and the project
  stops with `repair_unavailable`. The reopen spends no cycle, attempt or usage;
  asked again it returns its record.
- **The repair fits the package.** `project_org_package_repair_availability`
  measures what one more bounded repair needs and which limit stops it,
  including findings identical to an earlier targeted repair; the manager's
  decision lists it. When no bounded repair remains, the scheduler stops the
  project with `repair_unavailable` before any management session
  (`package_repair_unavailable`), and a decision is refused before any
  inference is bought. `repair_package` itself does not refuse identical
  findings: for any other package they stay with the existing rule of
  `finish_work_project`, which starts no identical repair. In
  `repair_package`, `project_org_package_repair_capacity` lets each role
  contract admit one more assignment within the package attempt limit, and moves
  a deadline only later and only when the manager sends one
  (`capacity:{role:{expectedContractHash,deadline}}`), never beyond the package,
  worker, manager or project deadline (`worker_resource_amended`,
  `package-repair-capacity-v1`). A refusal names the rule (`Bounded package
  repair unavailable: ...`) and the server records the measured numbers with it
  (`packageRepairCapacityFields`).
- **One rerun per assignment.** A failed contracted lifecycle job whose calls
  and usage records are all settled, that was not refused for authority or
  policy and was not rerun before (`project_org_lifecycle_rerun_eligible`), can
  be run once more by its manager's resource amendment
  (`lifecycle-rerun-v1`). Every existing check of the amendment applies: the
  contract's terms stay as they are apart from its tokens, token estimate and
  deadline, the tokens stay within the worker's own allocation and what remains
  of it, and the deadline moves only later and stays within the worker, manager
  and project deadlines. Until the manager decides, the project waits. When the
  rerun is used, or the job can be neither rerun nor corrected, the scheduler
  stops the project before any management session, in every shape, with
  `lifecycle_job_failed` ("The <phase> worker failed before its result could be
  verified: ..."); the routine exception the failure opened stays with its
  manager.
- **A correction of the job's own resources.** A failed contracted lifecycle
  job that the existing resource correction repairs is not a rerun and not a
  stop: a model request refused at admission whose measured shortfall
  `project_worker_request_correction` proposes, or a research `work` job that
  stopped before any call on exactly its own SMART token authority or on an
  unverified management model (`project_org_resource_correction_eligible`).
  The manager of its contract is asked (`resource_correction`), and its
  correction goes through the same governed resource amendment and its checks;
  the measured shortfall is decided without inference.
- **A window reopened by commissioning.** A lifecycle mission blocked only
  because its own window ran out, while its project still runs within its
  deadline (`project_org_mission_reopenable`), is reopened by the manager's next
  contract or amendment for its work: running again, with a deadline no later
  than the project deadline (`mission_window_reopened`). Window accounting is
  unchanged. A new contract for its work has the read-only context ceiling of a
  running mission; an amendment keeps the contract as it was admitted. The
  window is what such work lacks, so an amendment that repeats the saved contract
  unchanged reopens the mission too, and one decision may do so for each of
  several jobs that wait in it (since 20261222085000).
- **A refused job reaches its manager.** A claim refused for `SMART authority
  changed or expired`, `SMART assignment capacity exhausted`, `SMART cumulative
  token authority exhausted` or a missing manager admission flags the manager of
  its contract once per assignment, reason and contract
  (`assignment_returned_to_manager`). The manager's correction stage also takes
  a contracted job whose remaining window is shorter than its estimate, but only
  when the contract deadline is what binds it and a later deadline within the
  worker, manager and project deadlines would hold the estimate. Otherwise no
  correction could admit it, and the database does not offer the work to any
  manager (`project_org_attention_detail` names the window that is missing:
  the contract's estimate for one assignment against the earliest deadline of
  the work's reporting line, its worker, its manager and every node above
  them, and of the project, since every call of the work is refused once any
  node of that line is past its own deadline; `project_org_work_window`
  measures it). When nothing else of the stopped lifecycle mission can be
  decided, the scheduler stops the project before any management session, in
  every shape, with `window_unavailable` ("Worker window unavailable within its
  bounded authority: ..."), and the stop resumes when the recorded project state
  changes. Contracted work yet to run on a line with an accepted node is
  measured the same way when it is claimed: its claim is refused with the same
  reason, and once nothing of the running mission runs or can run, the project
  stops the same way. A decision that still lists such work is refused by name
  before any inference runs (`worker_window_unavailable`).
- **An accepted reporting line is reactivated.** Certify and
  `submit_component` accept a component only when every node that reports to
  it, every dependency and every package in it is accepted; they do not check
  its lifecycle work. So a manager can accept its workers, and a parent the
  manager's component, while lifecycle work of one of those workers is still
  open or yet to run. The manager's decision about that work, and every call of
  the work, are bounded by the remaining authority of the work's whole
  reporting line, the worker, its manager and every node above them
  (`project_org_remaining_tokens` leaves nothing while any of them is not
  active or is past its own deadline), and the manager's context lists only
  the work of active workers.
  Such a line is reactivated as the release reactivates a line for a new
  contract: each node of it that is accepted, or active with acceptance
  evidence or a component submission, becomes active without them, while the
  component's other workers stay accepted, and
  `organization_reporting_line_reactivated` records the manager, the mission,
  the work with its reason and worker, and each reactivated node with its kind,
  prior status and whether a submission was cleared. Both places that do this
  hold the mission-state lock that every claim takes first:
  - When the work waits for the manager's decision (a rerun, a resource
    correction, a window to reopen or a returned assignment), the scheduler
    reactivates the line, records the work with that reason, and asks the
    manager.
  - When contracted work yet to run is claimed, the claim reactivates the line
    before the work is admitted (`project_org_claim_line`, which the release's
    admission of every claimed assignment, `project_smart_assignment_guard`,
    runs before `project_smart_admit`), and records the work with the reason
    `claimed_assignment`. Nobody is asked: the work is admitted by its
    contract, with what remains of it, runs within it, and its outcome reaches
    its manager as every outcome does. Every claim of an assignment passes
    through that admission. The reactivation is part of the claim, so a claim
    refused for any other reason leaves the line as it was. Without it the
    release would admit the claim of an accepted worker and then refuse every
    call of the work with nothing remaining, and the job would stop the
    project with `lifecycle_job_failed`.

  The two workers of a covered project's own coding package are active again in
  the same way, with the reason `coding_package`, until that package is accepted
  ("The workers that carry the phases" above).

  Each parent above accepts its component again only after a new submission,
  and whether it does is its own decision. In the direct shape the line is the
  worker and the Project Director. A line with no accepted node is left as it
  is: the manager is only flagged, so a component submission its parent has
  yet to decide stays. A line accepted again while its work still waits is
  reactivated again; this is bounded by the work's deadlines, not by a count.
  Neither place reactivates a line that no deadline within it and the project
  can hold, such as a line with the manager or a node above it past its own
  deadline: listed work is offered to nobody, work yet to run is not claimed
  ("Worker window unavailable within its bounded authority: ..." is recorded
  with the refused claim), and the project stops by name under the window rule
  above. A manager whose sessions failed twice is not reactivated either: its
  parent decides first, also while the lifecycle mission still runs, and the
  claim of the manager's work yet to run is refused while that parent is active
  with its decision open ("Lifecycle work waits for the decision of the parent
  its manager's failed sessions were escalated to"); the release offers a
  refused claim again after its usual interval, and once the parent has
  decided, the claim reactivates the line and the work runs. A parent that is
  itself accepted cannot be asked, so the claim does not wait for it: it
  reactivates the line, that parent with it, which keeps the decision.
  Whichever node of the line is accepted, the claim reactivates the line.
  Work of a mission that has stopped is not claimed: the mission stops by what
  stopped it, for example a failed job that can be neither rerun nor corrected.

  A parent whose decision was asked for a component submission that a
  reactivation then clears keeps that request. In the research, specification
  and assessment phases the scheduler serves a deeper manager before its
  parent once the Project Director's plan is ready, and the manager is asked
  again when the work's outcome arrives, so when the manager submits its
  component again the parent's session decides that new submission. When the
  manager's sessions do not submit it again, the parent has one session for
  the cleared submission, in which nothing of it is left to decide; that
  session ends as any session does, and one that changed nothing is not
  repeated (`management_unchanged` below).
- **Two failed sessions go to the parent.** A manager whose management sessions
  failed twice (once, after a recorded recovery resume of the mission) since
  its last completed session that changed something, or since the standing
  authorization last retried its management, is not asked again about this
  work (`exhausted` in `project_org_attention_detail`): the release's own
  escalation, an exception owned by the manager's parent, is decided first.
  The work stays listed for the manager (`project_org_attention`), so the
  scheduler does not stop the project by name while the parent decides. The
  manager's work yet to run on a line with an accepted node waits for the same
  decision, and the scheduler serves that parent while the lifecycle mission
  still runs. When
  no manager is left to ask after the parent's decision, for example once the
  parent escalates the exception to the owner, the project worker's lifecycle
  branch stops a failed job with `lifecycle_job_failed` ("The <phase> worker
  failed before its result could be verified: ..."), which resumes when the
  recorded project state changes; a mission stopped by its own window takes the
  release's path for a blocked milestone (in research the research recovery
  first, then "A project milestone is blocked: ..."). In the assessment phase
  the Project Director also decides the assessment itself, and a decision that
  changes nothing stops with `management_unchanged`. In the direct shape the
  Project Director has no parent, and the release stops the project within its
  bounded retry authority as before.
- **The same state is not decided twice.** A management session records the
  state it decided about and, when it completes, the state after it and whether
  it changed nothing (`project_org_management_state`;
  `management_session_completed`). Only a committed batch of nothing but
  `ready`, after which the recorded state is the one the session began with,
  changed nothing; any other committed command counts as a change, whatever the
  digest shows. The batch decides because it cannot miss a command, whatever a
  command writes; the digest, of every record a management command writes, whole,
  apart from per-session bookkeeping, only tells when something has changed
  since. The manager whose latest session about the mission changed nothing is
  skipped, its decision flag kept, until the recorded state changes, the owner
  acts (resume, note, context, amendment, answer or approval) or, with standing
  authorization, the recovery interval passes. Queued organization work that can
  run still runs. When no other manager can decide and no such work remains, the
  project stops with `management_unchanged`, and the stop names which of these
  applies. The owner's resume of that stop is accepted whatever the state of the
  lifecycle mission, and a completed mission whose window has since passed no
  longer refuses a resume. Such a session is not a failure, and it does not
  restart the two-failure count.
- **Context limits are stated where they apply.** The read-only evidence
  ceiling (`smartContextPolicy`) is offered only for dependency-ready targets of
  a running mission or one the database would reopen; in any other lifecycle
  mission each read-only target states its worker's saved input limit
  (`applicableContextLimits`).

### A plan that its review refuses is corrected twice

A specification mission writes the plan, has it reviewed, revises it once with the findings and has the revision reviewed.
When this second review refused the plan too, the mission ended, and nobody could go on: no decision of a manager changes the
result of an ended mission, and a second start from the same saved plan was refused. The plan of a covered project of an
organization (`project_usage_metered`) is now corrected from its saved versions
(`20261222100260_refused_plan_revised.sql`, `lib/projects/specification-recovery.ts`, `lib/missions/plan-revision.ts`), and its
planning ends: approved, or after two corrections that did not settle it (`20270101150000_planning_ends.sql`).
Every other project keeps every rule it has.

- **Two corrections.** A correction is a revision, a version that starts from an earlier one, or another attempt at the form of the
  same text. It failed when its review refused it or when it did not have the form of a plan; an attempt without an answer (a provider, a
  lost worker) is none. `project_org_plan_corrections` counts
  them over every mission of the project since the owner last said something about it. After the second one the project is
  `blocked` (`project_hold_failure`) with the points that are still open, in the words of the review or the check that refused
  the plan, and the owner is told once. Every version and review is kept. What the owner says about the points starts the count
  again; "continue" is good for one further correction. No release, schedule or standing rule takes the project up.

- **The plan's next step comes before a manager.** `project_org_plan_step` runs first in the scheduler. When a specification
  mission ended without an approved plan, it ends the run of that mission (`project_org_revise_plan`: the run is marked
  `superseded` with its reason, its round and its last review, and `plan_revision` is recorded), and the next pass of the
  project worker starts the next version. The managers' open decisions are kept and follow after it. The ended mission with
  its texts, reviews and usage stays as it is; it is no milestone for the later steps.
- **Ordered work goes first.** What a manager had already ordered runs before the next version starts, and before an
  approved plan is saved: an order belongs to the scope under which it was given and could not start after the approval. An
  order that may not start any more, because its scope, its manager, its worker or its time has changed, ends with that
  reason and its manager decides anew (`project_org_return_assignment`); it is not offered again for ever. After a failed
  order the older ones and the rest of its decision wait for the next decision of their lead; the plan goes on without them.
- **Every such end counts.** The review refused the plan, in the first or in the second review (`plan_refused`); a worker
  failed, no provider answered or the window passed (`plan_interrupted`); or the approved text does not have the form of a
  plan, which the project worker finds when it saves it (`plan_invalid`). Only a question that the owner alone can answer
  (an essential clarification) ends no run: it goes to the owner, nothing starts before the answer, and after it the plan is
  written from its last version with the answer.
- **A decision of the owner is asked with the first version that needs it.** The reviewer can ask, and so can the writer of a
  game: an open question of its plan that blocks, or that belongs to a rule it could not settle, ends that version as an
  essential clarification (`ownerQuestion` in `lib/missions/plan-revision.ts`), without another attempt. The text, what its
  validation found and all reviews stay saved. What the owner replies right after the question is the answer; it is saved with
  its question, so the same question is never asked twice, and the project goes on with the specification when its research
  was reviewed (`20270101100000_owner_answer_continues_the_plan.sql`).
- **The writer computes its scenarios.** What a computation can decide (the moves of a game, a total, an order of states) is
  not imagined. Inside its one step the writer of a covered project's plan has the tool `run_simulation`
  (`lib/missions/simulation.ts`): its own deterministic program runs in QuickJS, compiled to WebAssembly, in a thread
  without an environment. It gets the plan as data and has no host function, module, file, network, clock or randomness;
  time (20 seconds), memory, output and the number of runs (four, `SIMULATION_LIMIT`) are bounded, because each run repeats the conversation. The writer can search for scenarios with it
  and correct them. Its last program that defines `check(specification)` is saved beside the plan and stays in use for every
  later correction and version.
- **Exactly the plan that is handed over is checked.** The application runs that check on the validated text, and a second
  time with expected results it has made wrong itself. A scenario that the check refuses, a model scenario that it leaves
  out, and a check that also accepts the wrong results go back to the writer with the reason, before any review. A game
  needs such a check; any other plan may have one. If the sandbox cannot start, that is logged and the plan goes to its
  review as before.
- **The program is a claim, never the measure.** The independent review is unchanged. It gets the program with the names of
  the scenarios that were run and of those that were not, and compares the rules in it with the sources. The plan does not
  contain it, so the implementation never sees it: the engine that is built later is tested against the reviewed scenarios.
- **Where the next version starts** (`selectPlanRevision`). From the newest saved text that has the form of a plan. A valid
  text that no review has judged goes to the review as it is. Every other one goes back to its writer together with the
  reviews of the earlier versions, the newest first, and with the reason why the last answer brought no usable text. The
  writer and the reviewer have the objective with every answer, amendment and context of the owner; a project note is only
  recorded. When these words change the objective, the Project Director plans for it before the next version is written.
  The instructions of the review are unchanged, and each version is reviewed completely and independently. An answer of the
  reviewer that cannot be used is asked for once more with the reason before the mission ends.
- **An unchanged version is no version.** A text that a review has already refused is not reviewed again. Its writer is told
  that it is identical and has the findings once more. Each such answer is a failed correction. A text that was refused before the owner added something may be right now, so it is reviewed again.
- **A word limit of the product is none of the plan.** "An answer of at most 40 words" in the outcome is a requirement the
  plan has to contain; the plan itself is measured by its characters (`measureResult`).
- **What a request leaves out.** The twelve newest reviews are handed over. When a request would pass its limit, the reviews
  of the oldest versions are left out first, then the end of the research text (4,000 characters always stay) and then, for a
  writer, the text it starts from; the request says so (`fittedPlanRequest`). The objective, the owner's words, the plan
  under review and its newest review are complete; only a review longer than the whole remaining room is shortened, finding
  by finding. The evidence of the managers is a different case: as the last resort, after all history, the finished texts of
  the plan's mission are named by reference, because no manager decides about them.
- **An interruption.** When a worker failed, no provider answered or the window passed, the plan goes on from its saved state after
  a pause of 5 minutes (`nextPlanAt` of the run). The same interruption again, or a third one in a row, stops the project like an
  unsettled plan. An answer, an amendment, more context or a note of the owner ends the pause.
- **The owner's resume.** A project whose plan mission the owner stopped, or whose time passed while the project was paused,
  goes on with the next version of the plan when the owner resumes it. It never does so by itself: a stop of the owner holds.
  Between two versions a resume, like everything else the owner says, ends the pause.
- **A changed objective ends the plan that was made for the old one.** An amendment ends every open research and plan mission
  of the project, also when a manager's session is the active mission at that moment.
- **A replaced plan leaves nothing open.** Once another mission has replaced a research or plan mission, the scheduler stops
  the jobs of the old one that still waited (`20261222100280_replaced_plans_are_over.sql`). The final assessment shows the
  managers every open job, and one of an earlier phase could not be placed there.
- **What the owner reads.** The project stays running, and the page and the conversation say what happens: "The independent
  review found open points in the plan. The plan is corrected with them now. All finished work is kept.", and while the next
  version is written: "The next version of the plan is being written with everything its reviews found."

## 7. Deployed acceptance

- The deployed build is checked by the same browser engine as the build-time
  verifier, in units: one control render, one scenario or one capture in one
  profile (`acceptanceUnits`, `runAcceptanceUnits` in
  `scripts/project-browser-engine.mjs`).
- `fill` on a dropdown chooses an option by value or text, as in the live
  check. The chosen option of a closed dropdown is seen in the dropdown's own
  box, and its other options are offered there: that box is what must be
  visible and readable, and a hidden option is not offered. An option of an
  open list has its own box and its text is measured there.
- Each server tick runs pending units inside a named time budget
  (`DEPLOYED_ACCEPTANCE_POLICY` in `lib/projects/deployed-acceptance.ts`),
  stores every finished unit (`deployed_acceptance_units`) and resumes on the
  next tick. Stored progress is bound to the project, the purpose, the head
  commit, the deployment, the contract and the engine version; any change
  discards it. The assembled result has the same shape as before.
- A unit ends complete (pass or product findings) or inconclusive with a typed
  reason (deadline, browser, network, server error, redirect loop, protection,
  measurement). Only complete product findings lead to a repair cycle.
  Inconclusive units are retried on later ticks while the project waits with a
  detail that names the reason; the policy bound (attempts per unit, total
  time) ends in a typed infrastructure stop that requests no repair.
- Pixel measurement and the separation of platform findings are on. The
  scenario matrix runs in the capture profiles; the larger profile set
  (including phone landscape) is checked by the build-time verifier on the
  same commit.
- Purposes: the project browser check, the assessment visual gate, the release
  phase's integration Preview and its live production verification.

## 8. Release

- After a project completes, the release phase (`lib/projects/release.ts`,
  table `project_releases`, workflow `.github/workflows/project-release.yml`)
  integrates the reviewed commit onto the default branch's head, opens a pull
  request, runs the full `ci` gate for that exact commit, and fast-forwards the
  default branch to it only when the gate succeeded. It then starts the
  migration workflow.
- **Integration is a merge.** What the project changed under its approved scope
  since its baseline, or for a repair since its line's latest release, is
  merged into the default branch's current tree
  (`scripts/project-release-integrate.mjs`), and `ci` runs on the result. Work
  that reached the same files meanwhile stays. Where both changed the same
  lines the release fails with `integration_conflict` and names the files;
  once they are reconciled, `project_release_retry` starts it again.
- A Preview has no identity service. A check of the approved contract that fails
  there only because the page stopped at the session gate (`sessionUnavailable`) is
  recorded as `onlyOnProduction` and left to the live verification, which runs
  the whole contract on production before the project counts as released. This
  needs a definition of done; every other failure still stops the merge.
- The release phase then has production built itself. It records the event
  `project_release_awaiting_production` and, where the production runtime
  holds the deploy hook of the default branch
  (`PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`, an https URL without
  credentials, query, port or fragment), requests the production build of
  the default branch's head. The hook builds the head of the branch when the
  build starts, not a chosen commit, so a build is requested only for a
  verified head: the release's own merge commit (qualified in full and
  migrated before this state), or a descendant of it whose own checks on
  exactly that commit succeeded. Those are the qualification workflow (a push
  run on the default branch, or a dispatched full run on any branch of the
  repository, which is how another release's merge is qualified) with its
  passed `gate` job of that commit, the production migration on the default
  branch, and the website reviews where a push run of them exists. The newest
  run of each decides. A head that does not contain the merge is never
  verified.
- Every check of a head is evaluated, and each cause is either pending or
  blocked. Pending: a run that is still running or has not started yet, or a
  required run (the qualification, the production migration) that is still
  missing within 15 minutes (`checkGraceSeconds`) of the release first seeing
  that head.
  The release records the head it sees and when it first saw it
  (`project_releases.production_head`, `production_head_seen_at`, event
  `project_release_production_head`), so a missing run is judged by the age
  of its head, not by how long the release has waited. Blocked: a failed run;
  a qualification without its passed `gate` job; a required run still missing
  after that grace (run `ci.yml` for exactly that commit, or the production
  migration workflow on the default branch at exactly that commit); a run that
  has not started (queued, pending, requested or waiting) more than 30 minutes
  (`impedimentAfterSeconds`) after its latest attempt started (a run that is
  run again keeps its id and creation time, and its start time is set anew):
  another run of its concurrency group, a runner or an approval of its
  environment holds it (approve, cancel or rerun what holds it). A run in
  progress stays pending: its job timeouts end it. Blocked causes are stated
  at once as `production_head_unverified`, with the pending ones named as
  still running. Where a blocked cause needs the default branch corrected (a
  head without the merge, a failed run, a qualification without its `gate`
  job), the action is that correction alone; otherwise every required action
  is listed, closed once by what follows ("the release continues once all of
  them succeeded"). Its key is the commit and its blocked causes, so a newer
  commit, or a changed cause on the same commit (a failed qualification
  passed on a rerun, then the migration failed), is stated again.
- Every action fits the project note whole (`Release waiting (<kind>): `
  and at most 600 characters of the action), also for the longest
  repository name GitHub allows: several runs that have not started are one
  action that names the first by its URL and the others by their ids, and a
  list of required actions names the commit once ("that commit" after it).
  The detail names each run by its URL, as far as its own bound of 900
  characters allows.
- Every statement that asks a person to deploy a head, or says when the
  release requests one, names all of that head's own checks: its
  qualification (`ci.yml` with its `gate` job), its production migration
  (`migrate.yml`) and its website review (`website-reviews.yml`, where a push
  run of it exists). This includes the 14-day timeout and the message that
  starts the wait. A statement that named fewer would have a person deploy a
  head that the release then refuses, or say that the release requests a head
  that it does not request yet.
- No request is sent while another release of the repository merges (its
  merge may land on the default branch before its production migration ran)
  or verifies production live (a new build would end that verification), or
  while another release requested the same head less than 15 minutes ago. The
  other releases are looked at before the head, so their fast-forward and
  migration are never judged in between; while the hook is refused, only
  whether the head contains the merge is looked at then.
- Each request is recorded before the hook is called (`production_requested`
  with the outcome `requesting`, event `project_release_production_requested`),
  which counts it per head and per release; if that record fails, nothing is
  sent. The hook's answer is recorded after the call (`requested` with the
  provider's job reference, or `failed` with the reason and its class, `gone`
  or `down`; event `project_release_production_request_result`), and the
  release keeps the last answer (`project_releases.production_request_outcome`)
  and since when no request was accepted (`production_unanswered_since`, the
  start of the current outage). The head is read again before
  the call (nothing is sent if it moved) and after it (a move is recorded with
  the answer). The same head is requested again after 15 minutes, the interval
  doubling up to 2 hours (`RELEASE_POLICY.production`); a new verified head is
  requested at once. The database keeps the counters
  (`project_releases.production_requests`, `production_head_requests`) and
  refuses more than 1000; the release stops at `requestLimit`. The hook URL
  appears in no record, event, text, error or log.
- A refused request is classed by what the refusal means. Gone (HTTP 4xx
  other than 408 and 429): the hosting provider refuses this hook (deleted,
  regenerated or wrong). It is stated at once as `production_request_failed`,
  keyed by the head: deploy exactly the default-branch head to production,
  which completes this release; for later releases, create a new deploy hook
  of the default branch, store only its URL as the production variable (it
  reaches the release phase with the next production deployment), and have a
  person delete every other deploy hook of the project. Until a request is
  accepted, the release keeps requesting on its retry interval (so a restored
  hook is found), and no statement says that it requests the build by itself:
  a head to correct is stated with the action to correct the branch and then
  deploy exactly the corrected head once its own checks succeeded, and a new
  head is stated at once as `production_deployment_pending` (deploy exactly
  that head once its own checks succeeded). So it is while another release
  comes first, once the release found that the head contains the merge; a
  head without it is a head to correct. Down (no answer, a timeout, 408,
  429 or 5xx): the request was not accepted; recorded, not stated by itself;
  the release requests again by itself. Only when no request was accepted for
  six hours (`noticeSeconds`, counted from `production_unanswered_since`) is
  it stated, as `production_request_failed` keyed `down`: once per outage
  however many heads are pushed, with the current head only in the detail,
  and the action to deploy exactly the default-branch head once its own
  checks succeeded. An outage is a run of such requests none further apart
  than the longest retry interval and the slowest production poll (2 hours
  and 10 minutes, `requestRetryMaxSeconds` and `pollSeconds.productionSlow`).
  It is measured until now, but never past that gap after its last request,
  so its measure never becomes shorter and a stated outage is never taken
  back: after a longer gap without a request (while the head's checks failed,
  or another release merged), the next request that is not accepted starts a
  new outage (the release records it with `restart`) only if the outage had
  not lasted six hours by the end of that gap; otherwise that request
  continues it, and it ends only when a request is accepted or the hook is
  refused. The detail says what happened: the HTTP status the provider
  answered, or that the request got no answer (the provider may still have
  started a build).
- A statement that needs a person (a head to correct or to deploy, a refused
  hook or one whose requests were not accepted, the request limit) is not
  replaced by one that says no action is needed until what it asked for is
  moot: the head it is about is no longer the default-branch head, or a
  request was accepted. Once the default-branch head moved on from the head
  it is about, what holds for the new head is stated at once in its place, not
  after the notice period: the wait (or, while the hook is refused or without
  a hook, the request to deploy exactly that head; during an outage that
  lasted six hours, that outage, whose detail names the head and the time of
  the last request, and then what the release waits for). That replacement is
  made at most once per move; a head that does not move is not stated again.
- A wait that needs nobody is one kind without a key, `production_pending`,
  stated after six hours of waiting: while checks run, while a requested build
  is awaited, and while the release waits for another release. After a
  request that was not accepted, the wait is stated by the next request,
  whose detail says how that request went. Its action names no
  commit, so it stays true when the default branch moves; commits are named
  only in its detail, which says what was the case. Repeated pushes and
  requests do not state it again. An accepted request states
  `production_pending` at once when the current statement needs a person.
- A request is never proof. The release continues once the running
  production server reports a commit that is the default-branch head,
  contains the merge and is verified as above, however it was deployed. It
  then verifies the live page with the browser engine and closes the
  originating issue with a link to the release. With automatic domain
  assignment (operator notes) every production build goes live once it is
  ready, so a requested build goes live by itself. So does the build of a push
  in the seconds before the provider starts the requested build: it serves
  production at once, possibly before its own migration ran or after it
  failed; only the release's acceptance waits for that commit's checks. A
  push to the default branch never deploys by itself (`vercel.json`).
- Without a usable hook (none or an invalid one in the production runtime,
  before the migration that adds the counters, or at `requestLimit`) the
  release checks the head the same way and asks whoever operates production
  to deploy. Blocked causes are stated at once (`production_head_unverified`,
  with the action to correct the branch and then deploy exactly the corrected
  head once its own checks succeeded). Otherwise it asks to deploy exactly the
  default-branch head (`production_deployment_pending`, keyed by the head;
  while that head's checks still run, once they succeeded): after six hours,
  or at once when it replaces a statement that asked for a correction or one
  about an earlier head. Its detail names the commit production must run:
  exactly that head (which contains the merge), or the merge itself while it
  is the head. At the limit the same is stated at once as
  `production_request_limit`.
- Only the server's own repository can be released this way.

### The definition of done, and completion that ends

The owner's request decides when a project is complete. `project_definitions` keeps it verbatim with the outcomes it
asks for (`lib/projects/definition-of-done.ts`): every sentence of the request belongs to an outcome or is named as
background, every outcome has measurable criteria, and each names what proves it: a live check, a scenario of the
browser contract, or a record (`full_ci`, `independent_review`, `release`). The specification of a covered project
carries it as `definitionOfDone`; a plan without a complete one is refused with everything that is missing, its
independent review judges it against the owner's words, and the approval of the scope freezes it. The row never
changes. Only `project_definition_amend`, with the owner's own message, adds a version.

A live check (`scripts/project-live-contract.mjs`, `scripts/project-live-scenarios.mjs`) runs on production after the
deployment: it uses the product as a person would and then reads the result; `fill` also chooses an option of a dropdown. A check that only finds an element, reads
before it acts or accepts any text is refused. Where a check needs the owner signed in, the server makes a session for
that one check and ends it afterwards, and only while `owner_live_check_grants` holds the owner's permission; without
it the release waits, says so once, and does not time out. What a check created is undone by its `cleanup`, whether it
passed or not. A failed check runs a second time before it counts.

`work_projects.status` is the only record of completion, and `completed` has one writer: the release, in the
transaction that records the proof of every outcome on the running production commit. The stages before it are separate:

| Status | Meaning |
| --- | --- |
| `running` | development, its repair, its independent review |
| `verifying` | the development is accepted; the release brings it to production and verifies it there. Not complete |
| `blocked` | among other stops: its release stopped, or cannot start. Not complete |
| `completed` | production has proven every outcome of the latest definition |

`project_completion_guard` refuses `completed` from any writer (`PROJECT_COMPLETION_UNPROVEN`) unless a `released`
release of exactly this verified work holds a passed live result of exactly its production commit and of the latest
definition, with nothing unmet (`project_production_proven`). `project_lifecycle` names the stage: development,
independent_qa, ready_for_deployment, deployed, production_verification, release_blocked, complete. It is derived from
the status and the release and decides nothing. The state `released` needs the same proof
(`PROJECT_RELEASE_OUTCOMES_UNPROVEN`).

- A failure on production closes the release and returns the project to the repair of its accepted package with the
  findings (`project_release_return`), once per outcome. The second failure of the same outcome stops, is reported and
  leaves the project `blocked` (`project_release_escalated`): no schedule, recovery or resume moves it, only
  `project_release_retry` once its cause is resolved, which verifies again.
- The coder and the reviewer of every run read the whole frozen definition, the criteria and the live checks, beside the
  findings of a repair (`definitionForCoding` in `lib/projects/store.ts`). A repair that reads only what failed can
  break what passed. After an amendment everyone who builds, reviews or accepts the work also reads the owner's words
  (`ownerChange`), which decide where the earlier objective, plan or package says something else.
- A completed project stays completed (`PROJECT_COMPLETION_TERMINAL`). No resume, schedule or recovery can start it.
- An amendment of a completed project returns it to `verifying`: the live result is verified again. No development starts unless that fails.

## Operator notes

- Production must run the default branch's head for an owner decision to be
  accepted and for a dispatch to start (`qualifiedOrdinaryDevelopmentRelease`).
  A project release requests that build itself where the hook is configured
  (section 8). After any other merge to the default branch, deploy that exact
  commit through the Vercel API (an exact-SHA deployment; the hook cannot pin
  a commit).
- The hook is configured in this order (`docs/deployment.md`, "Deployment
  authority"), and until all four steps are done the release behaves as
  without a hook. Vercel lets no agent confirm the deletion of a deploy hook;
  a person confirms every deletion.
  1. Create a new deploy hook of the default branch for the release phase and
     store only its URL as the sensitive production variable
     `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`. The URL is never printed,
     logged or copied anywhere else. Never store a hook that existed before
     this step: its URL may have been copied wherever it was ever shown.
  2. Delete every other deploy hook of the project: once automatic assignment
     is on, a request to any of them puts the current head of the default
     branch live without the release's checks. Deleting a hook needs a
     person's confirmation at Vercel; an agent never deletes one alone. A
     remaining hook whose URL was ever shown where someone without access to
     the Vercel project could read it (a repository, an issue or pull request,
     a shared chat or log, a public page) is deleted before step 3, by a
     person. A remaining hook whose URL was shown only inside Vercel or in
     records only the project's owner can read may stay while step 3 goes
     ahead; the release record then names it, says where its URL was shown,
     and asks the owner to delete it. Nothing depends on such a hook, so
     deleting it later changes nothing else.
  3. Turn on automatic domain assignment for the Vercel project
     (`autoAssignCustomDomains=true`) and read it back.
  4. Make one production deployment, of the commit production runs now or of
     the head of the default branch once its `ci` (with its `gate` job),
     `migrate-and-deploy` and `website-reviews` succeeded on exactly that
     commit, which carries the variable to the runtime. The runtime reads the
     variable only from this deployment on, so the release requests no build
     before assignment is on.

  Never turn automatic assignment on while a deploy hook exists whose URL
  someone without access to the Vercel project could read; if one is found
  while assignment is on, a person deletes it at once.
- Anyone who can read the Vercel project (its dashboard, API tokens, connected
  agents) can read the hook URL and, with automatic assignment, put the
  default branch's current head live without any of the release's checks.
  Deleting a hook revokes every copy of its URL at once (a person confirms).
  To replace the release phase's hook: create a new hook, replace the variable
  with only its URL, make one production deployment as in step 4, then delete
  the old hook.
- A new migration must sort after every migration of the default branch when
  it merges: the production migration audit refuses for good every unapplied
  file that sorts at or before the newest applied one, and with it every later
  production migration, so every later default-branch head stays unverified
  and project releases stop at their migration. `ci` checks the order against
  the default branch as fetched at the start of its run
  (`scripts/check-migration-order.mjs`), so it fails a pull request's `ci`
  once that `ci` runs after the conflicting merge; it does not block a merge
  by itself, and a pull request's run is not repeated when the default branch
  moves. Run the check again against a freshly fetched default branch right
  before merging a change that adds a migration.
- A rollback at Vercel pauses automatic assignment until a deployment is
  promoted again. Meanwhile each request of the release is another staged
  production build (every 15 minutes, doubling to 2 hours), and the release
  states `production_pending`.
- A fix released during a delivery does not need a new owner decision: the
  continuation rebinds an unclaimed authority to the newer qualified release
  without using a run.
