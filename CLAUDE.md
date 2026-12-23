# Working in this repository

## Finish line first

Given by the owner on 2026-12-23. These rules govern how Claude works on this repository. Where they conflict with
"Monetary limits never stop" or "Nothing stops a covered project for good" below, these win. They do not change the
release rules.

**Current finish line:** Katie builds checkers, and the owner can play a full game of it on their iPhone.

1. **One finish line at a time.** Only the owner changes it. When it is met, ask the owner for the next one.
2. **Nothing else is worked on until it is live.** Finishing a release that is already half live counts only where the
   finish line needs it.
3. **Fix only what blocks the finish line, with the smallest fix that works.** Before starting a change, name the step
   it unblocks. No general mechanism, cleanup or extra hardening unless the finish line cannot be reached without it.
   Put every other idea in one "later" list and leave it there.
4. **Two failures at the same step means stop.** A second failed attempt, a repair that needs another repair, or a
   follow-up release for the same step counts. Do not start a third. Tell the owner in plain words what is stuck and
   the simplest way around it, including building the thing directly without the Developer Orchestrator, and wait for
   their answer.
5. **Finished means the owner can use it.** Merged, deployed or passing tests is not finished. Begin every update with
   "Can you use it yet? Yes" or "Can you use it yet? No", then what is left.

## Standing directives from the owner

These were given by the owner on 2026-12-20 and stay in force until the owner changes them.

- **Do not bring up money with the owner.** Do not mention, ask about or report costs, budgets, prices, spending or
  limits unless the owner asks. This applies to every coding project, not only this one. Keep tracking usage in the
  ledgers and records as before; tracking is wanted, talking about it is not.
- **The owner does not approve Developer Orchestrator work.** Delivery plans are committed on the owner's standing
  authorization (`developer_standing_authorizations`, see `docs/developer-orchestrator/general-delivery.md`). Do not
  send the owner approval requests for Developer Orchestrator deliveries, and do not build flows that wait for one.
  This covers a new project's first terms, the organization's financial authority (and binding it again to an
  objective a clarification changed), its scope approval and the delivery plans that follow ("Standing
  authorization" in that document). Questions about the requirements still go to the owner; a guest's or a managed
  agent's project is decided as before, and so are a provider trial's financial authority and scope approval. Known
  limitation: a provider trial or a full-game benchmark project started in a covered owner's chat is still created
  with the standing first terms before its own controls are applied (latent: no new trial or benchmark project can be
  created today).
- **Monetary limits never stop a Developer Orchestrator project.** Usage is metered and recorded; a limit that would
  stop a covered project is a defect to fix in the general mechanism, not something to ask the owner about.
  "Finish line first" decides when that fix is made.
- **Nothing stops a covered project for good.** A project blocked by a failed management session returns to running
  by itself (`project_standing_resume`, see "A management session that fails" in the same document). A new kind of
  stop gets the same treatment: a general, recorded way back, not a hand-written recovery for one project.
  "Finish line first" decides when that is built, and when to stop and tell the owner instead.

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
- Schema changes go only through `supabase/migrations/` and the `migrate-and-deploy` workflow. A new migration must sort
  after every migration on `main` when it merges: the production audit refuses for good every unapplied file that sorts
  at or before the newest applied one, and with it every later production migration. `ci` checks this against `main`
  as fetched at the start of its run, so it fails a pull request's `ci` once that `ci` runs after the conflicting merge;
  it does not block a merge by itself, and a pull request's run is not repeated when `main` moves. Run the check again
  right before merging a change that adds a migration (`git fetch origin` and then
  `node scripts/check-migration-order.mjs origin/main <head>`), and rename the new file if the check fails.
- The test runner (`scripts/run-tests.mjs`) counts skipped tests as failures.
