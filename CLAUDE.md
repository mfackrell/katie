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
  exact commit and read the alias back. The Vercel project gives its production domain to every production deployment
  once it is ready (`autoAssignCustomDomains`): a dashboard redeploy, `vercel --prod` and a call of the deploy hook go
  live without a promotion step.
- A project release deploys production by itself. Once its merge commit is migrated, the release phase requests the
  production build of `main` through the deploy hook held by the production runtime
  (`PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`), only for a head that is its own merge commit or a descendant whose own
  checks succeeded on exactly that commit (`ci` with its `gate` job, pushed or dispatched; `migrate-and-deploy`;
  `website-reviews` where a push run exists), and not while another release verifies production live. The hook builds
  the branch head when the build starts, so a push in those seconds is built unchecked: the release accepts a running
  production only at a head that passed those checks. A push to `main` still never deploys (`vercel.json`).
- Schema changes go only through `supabase/migrations/` and the `migrate-and-deploy` workflow.
- The test runner (`scripts/run-tests.mjs`) counts skipped tests as failures.
