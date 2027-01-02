# Working in this repository

## Standing directives from the owner

These were given by the owner on 2026-12-20, changed by the owner on 2027-01-01 (spending ceiling, two corrections, lean
planning), and stay in force until the owner changes them.

- **Do not bring up money with the owner,** except where a project reaches its spending ceiling: then say once what was spent,
  the ceiling, and how to raise it. Otherwise do not mention, ask about or report costs, budgets or prices unless the owner
  asks. Keep tracking usage in the ledgers and records.
- **The owner does not approve Developer Orchestrator work.** Delivery plans are committed on the owner's standing
  authorization (`developer_standing_authorizations`, see `docs/developer-orchestrator/general-delivery.md`). Do not
  send the owner approval requests for Developer Orchestrator deliveries, and do not build flows that wait for one.
  This covers a new project's first terms, the organization's financial authority (and binding it again to an
  objective a clarification changed), its scope approval and the delivery plans that follow ("Standing
  authorization" in that document). Questions about the requirements still go to the owner; a guest's or a managed
  agent's project is decided as before, and so are a provider trial's financial authority and scope approval. No new
  trial or benchmark project can be created. Spending above a project's ceiling is the one thing that always needs the
  owner's own words, with an amount.
- **Each project has one spending ceiling, $5 unless the owner says otherwise.** It counts everything the project spent and
  has reserved, over every mission, task, run and restart; at the ceiling the work is saved and the project stops
  (`project_spending_hold`, "One spending ceiling for the whole project" in the same document). Never raise it, start work
  around it, or add a second count. Every other recorded figure (tokens, a worker's share, a stage) is a record; one that
  stops a covered project is a defect to fix in the general mechanism.
- **Planning and repairs end after two corrections.** One author writes the plan and one independent reviewer judges it; two
  corrections that do not settle it, or two repairs that do not solve the same cause, stop the project with its checkpoint and
  what is still open. The counts belong to the project (`project_org_plan_corrections`, `unsolvedProblem`). Only the owner's
  words lift the stop of a plan. Do not add planners, reviewers, managers or recovery layers.
- **The same failure is never repeated under unchanged conditions.** One automatic retry, because the first failure may
  be transient. After the second identical one the project stands still: its status is `blocked` with the blocker, the
  last progress and the next action, the owner is told once, and nothing is spent. A release that changed the failed
  step, or the owner's "continue", is good for exactly one further attempt from the saved work. The count belongs to
  the project; no new dispatch, plan, task or restart starts it again. A testing environment that fails before the
  candidate's tests is repaired as such and never sends the code back to development ("The same failure twice" in the
  same document). A new kind of stop uses `project_hold_failure`; no second recovery mechanism is built beside it.

## Releasing

- Production must run the head of `main` for the Developer Orchestrator to accept decisions and start runs. After a
  merge to `main`, wait for `ci`, `migrate-and-deploy` and `website-reviews` on the merge commit, then deploy that
  exact commit through the Vercel API (an exact-SHA deployment) and read the alias back. The deploy hook is no
  exact-commit deploy: it builds whatever the head of `main` is when the build starts. With automatic domain assignment
  (`autoAssignCustomDomains`) every production deployment goes live once it is ready, without a promotion step: an
  exact-SHA deployment, a call of the deploy hook by anyone who holds its URL, a dashboard redeploy, `vercel --prod`.
- A project release has production built by itself once the hook is configured, in this order (`docs/deployment.md`,
  "Deployment authority"): (1) create a new deploy hook of `main` for the release phase and store only its URL as the
  sensitive production variable `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK` (never print, log or copy the URL; never store
  a hook that existed before); (2) delete every other deploy hook of the project. Deleting a hook needs a person's
  confirmation at Vercel; an agent never deletes one alone. A remaining hook whose URL was ever shown where someone
  without access to the Vercel project could read it is deleted before step 3, by a person; one whose URL was shown only
  inside Vercel or in records only the project's owner can read may stay, and the release record then names it, says
  where its URL was shown, and asks the owner to delete it; (3) turn on automatic assignment and read it back; (4) make
  one production deployment, of the commit production runs now or of the head of `main` once its `ci` (with its `gate`
  job), `migrate-and-deploy` and `website-reviews` succeeded on exactly that commit (the runtime reads the variable only
  from this deployment on; until then the release asks the operator to deploy exactly the verified head). Never turn
  automatic assignment on while a deploy hook exists whose URL someone without access to the Vercel project could read;
  if one is found while assignment is on, a person deletes it at once. Once its merge commit is migrated, the release
  phase requests the production build of `main` only for a head that is its own merge commit or a descendant whose own
  checks succeeded on exactly that commit (`ci` with its `gate` job, pushed or dispatched; `migrate-and-deploy`;
  `website-reviews` where a push run exists), not while another release merges or verifies production live, and only
  after recording the request. The hook builds the branch head when the build starts, so a push in those seconds is
  built unchecked and goes live at once; the release accepts a running production only at a head that passed those
  checks. A push to `main` still never deploys (`vercel.json`). Anyone who can read the Vercel project can read the hook
  URL; deleting a hook revokes every copy of its URL (a person confirms). To replace the release phase's hook: create a
  new hook, replace the variable with only its URL, make one production deployment as in step 4, then delete the old
  hook.
- Intelligent Developer's runtime (`intelligent-developer/`) is a separate Vercel project that no push deploys; see
  `intelligent-developer/README.md`, "Deploying".
- Schema changes go only through `supabase/migrations/` and the `migrate-and-deploy` workflow. A new migration must sort
  after every migration on `main` when it merges: the production audit refuses for good every unapplied file that sorts
  at or before the newest applied one, and with it every later production migration. `ci` checks this against `main`
  as fetched at the start of its run, so it fails a pull request's `ci` once that `ci` runs after the conflicting merge;
  it does not block a merge by itself, and a pull request's run is not repeated when `main` moves. Run the check again
  right before merging a change that adds a migration (`git fetch origin` and then
  `node scripts/check-migration-order.mjs origin/main <head>`), and rename the new file if the check fails.
- The test runner (`scripts/run-tests.mjs`) counts skipped tests as failures.
