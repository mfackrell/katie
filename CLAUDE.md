# Working in this repository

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
- **Nothing stops a covered project for good.** A project blocked by a failed management session returns to running
  by itself (`project_standing_resume`, see "A management session that fails" in the same document). A new kind of
  stop gets the same treatment: a general, recorded way back, not a hand-written recovery for one project.

## Releasing

- Production must run the head of `main` for the Developer Orchestrator to accept decisions and start runs. After a
  merge to `main`, wait for `ci`, `migrate-and-deploy` and `website-reviews` on the merge commit, then deploy that
  exact commit through the Vercel API (an exact-SHA deployment) and read the alias back. The deploy hook is no
  exact-commit deploy: it builds whatever the head of `main` is when the build starts. With automatic domain assignment
  (`autoAssignCustomDomains`) every production deployment goes live once it is ready, without a promotion step: an
  exact-SHA deployment, a call of the deploy hook by anyone who holds its URL, a dashboard redeploy, `vercel --prod`.
- A project release has production built by itself once the hook is configured, in this order: first delete every
  existing deploy hook of the Vercel project (a hook that existed before may have been copied wherever its URL was
  shown); then create a new deploy hook of `main` and store only its URL as the sensitive production variable
  `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`; then turn on automatic assignment and read it back; then make one production
  deployment, which carries the variable to the runtime (until then the release asks the operator to deploy exactly the
  verified head). Never turn automatic assignment on while a deploy hook created before the first step still exists.
  Once its merge commit is migrated, the release phase requests the production build of `main` only for a head that is
  its own merge commit or a descendant whose own checks succeeded on exactly that commit (`ci` with its `gate` job,
  pushed or dispatched; `migrate-and-deploy`; `website-reviews` where a push run exists), not while another release
  merges or verifies production live, and only after recording the request. The hook builds the branch head when the
  build starts, so a push in those seconds is built unchecked and goes live at once; the release accepts a running
  production only at a head that passed those checks. A push to `main` still never deploys (`vercel.json`). Anyone who
  can read the Vercel project can read the hook URL; deleting the hook revokes it (then create a new one, store only its
  URL and deploy once).
- Schema changes go only through `supabase/migrations/` and the `migrate-and-deploy` workflow. A new migration must sort
  after every migration on `main` when it merges: the production audit refuses for good every unapplied file that sorts
  at or before the newest applied one, and with it every later production migration. `ci` checks this against `main`,
  and a merge group also against the groups queued before it; check it again right before merging a change that adds a
  migration (`git fetch origin` and then `node scripts/check-migration-order.mjs origin/main <head>`), and rename the
  new file if the check fails.
- The test runner (`scripts/run-tests.mjs`) counts skipped tests as failures.
