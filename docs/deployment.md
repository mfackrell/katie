# Deployment and Rollout Order

This project should deploy with a **repeatable migration step** that runs before application containers start serving traffic.

## Deterministic runtime commands
Use explicit Node entrypoints in containers instead of implicit package manager resolution.

- API runtime command: `node --disable-warning=DEP0169 ./node_modules/next/dist/bin/next start -p 3000`
- Worker runtime command: `node --disable-warning=DEP0169 ./node_modules/next/dist/bin/next start -p 3001`

This avoids environment-dependent command resolution and keeps runtime startup deterministic.

## Repeatable migration strategy
Do **not** rely only on one-time `initdb` mounts.

Use `scripts/run-migrations.sh`, which:
- Creates `public.schema_migrations` if it does not exist.
- Acquires a PostgreSQL advisory lock so only one migrator runs at a time.
- Applies SQL files in `supabase/migrations/*.sql` in filename order.
- Stores checksum + version for each applied migration.
- Fails fast if a previously applied migration file was modified.

This strategy is safe for repeated deploys and concurrent rollout attempts.

The production runner (`npm run db:migrate`, `scripts/run-migrations.mjs`, run by `.github/workflows/migrate.yml`) first audits the ledger (`scripts/audit-migration-authority.mjs`) and refuses every unapplied file that sorts at or before the newest applied one: such a file is never applied, and every later run fails until it is renamed. A new migration must therefore sort after every migration of the default branch when it merges, also when two changes that each add one merge one after the other. `ci` runs a check for every pull request, merge group and dispatched commit (`node scripts/check-migration-order.mjs origin/main HEAD`): it asks the same audit what it would refuse once the change has merged, with the migrations of the default branch as fetched at the start of the run as the applied ones (and the historical ones pinned in `scripts/migration-provenance.json` as native history), and for a merge group also with those of its parent commit. So it fails a pull request's `ci` once that `ci` runs after the conflicting merge. It does not block a merge by itself (nothing requires it to pass before a merge), and a pull request's run is not repeated when `main` moves. Run the check again against a freshly fetched default branch right before merging, and rename the new file if it fails.

## Docker Compose rollout order
The deployment sequence should always be:

1. **Migrate**
   ```bash
   docker compose run --rm migrate
   ```
2. **Start API + worker**
   ```bash
   docker compose up -d api worker
   ```
3. **Wait for health checks**
   ```bash
   docker compose ps
   ```
   Confirm both `api` and `worker` are `healthy` before routing traffic.

## CI/CD recommendation
In CI/CD pipelines, use separate stages/jobs with hard ordering:

1. `migrate`
2. `deploy api + worker`
3. `verify health`

If step 1 fails, do not deploy runtime services.

For this repository's production path, `.github/workflows/migrate.yml` is the deployment gate:
- `migrate` runs `npm run db:migrate` using production `DATABASE_URL`.
- `deploy_vercel` is blocked behind `needs: migrate`.
- Production deployments should be triggered through this workflow (not a direct auto-deploy path that skips migrations).

## Deployment authority (enforced)
A production deployment is created, and with automatic domain assignment goes live once it is ready, in each of these ways:
- the release operator's exact-SHA deployment through the Vercel API (the only way that pins a commit);
- a request of the Developer Orchestrator's release phase through the deploy hook (`docs/developer-orchestrator/general-delivery.md`, section 8);
- any request to the deploy hook URL by anyone who holds it;
- a redeploy from the Vercel dashboard;
- `vercel --prod` with a Vercel credential.

The repository enforces one control: Git pushes. Direct Git-based production deployments are disabled through `vercel.json` (`git.deploymentEnabled.main: false`); a push to `main` never deploys. Unrelated feature-branch Preview deployments continue. Every other way is controlled only by who holds Vercel access or the hook URL.

Rules:
- `.github/workflows/migrate.yml` **only runs production database migrations**; it does not deploy or promote application code. Its earlier description as an enforced deployment trigger was inaccurate.
- The release operator deploys an exact reviewed Git SHA to production through the Vercel API after `ci`, `migrate-and-deploy` and `website-reviews` succeeded on it, and must not bypass required migrations or owner authority. The original Developer Orchestrator's guarded `CLOSE → PROMOTE → VERIFY → OPEN` protocol, with its note on automatic assignment, applies while its security gate is active (`docs/qualification/mission79-production-release-fence.md`).
- The release phase requests the production build of `main` through the deploy hook held by the production runtime (`PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`, a sensitive production variable). It does so only after its own merge commit was qualified in full and migrated; only for a head that is that commit or a descendant whose own checks succeeded on exactly that commit (`ci` with its `gate` job, `migrate-and-deploy`, and `website-reviews` where a push run exists); not while another release of the repository merges or verifies production live, or requested the same head less than 15 minutes ago; and only after it recorded the request. It requests the same head again after 15 minutes, doubling up to 2 hours, and stops after `requestLimit` (500) requests of the release; from then on it asks the operator to deploy exactly the verified head.
- A deploy hook builds the head of its branch when the build starts and cannot pin a commit. A push in the seconds between the release's last check and the start of the build is built unchecked, and with automatic assignment it serves production at once, possibly before its own migration ran or after it failed. Only the release's acceptance waits: it does not take that build as its release until the commit's own checks succeeded.
- Configuration order, a precondition of the release phase's requests. A deploy hook that existed before may have been copied wherever its URL was ever shown, and with automatic assignment any request to a hook puts the current head of `main` live. Vercel lets no agent confirm the deletion of a deploy hook; a person confirms every deletion. So:
  1. Create a new deploy hook of `main` for the release phase and store only its URL as the sensitive production variable `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`. The URL is never printed, logged or copied anywhere else. Never store a hook that existed before this step: its URL may have been copied wherever it was ever shown.
  2. Delete every other deploy hook of the project: once automatic assignment is on, a request to any of them puts the current head of `main` live without the release's checks. Deleting a hook needs a person's confirmation at Vercel; an agent never deletes one alone. A remaining hook whose URL was ever shown where someone without access to the Vercel project could read it (a repository, an issue or pull request, a shared chat or log, a public page) is deleted before step 3, by a person. A remaining hook whose URL was shown only inside Vercel or in records only the project's owner can read may stay while step 3 goes ahead; the release record then names it, says where its URL was shown, and asks the owner to delete it. Nothing depends on such a hook, so deleting it later changes nothing else.
  3. Turn on automatic domain assignment (`autoAssignCustomDomains=true`) on the Vercel project and read it back.
  4. Make one production deployment, of the commit production runs now or of the head of `main` once its `ci` (with its `gate` job), `migrate-and-deploy` and `website-reviews` succeeded on exactly that commit, as an exact-SHA deployment, which carries the variable to the runtime. The runtime reads the variable only from this deployment on, so the release requests no build before automatic assignment is on.

  Never turn automatic assignment on while a deploy hook exists whose URL someone without access to the Vercel project could read; if one is found while assignment is on, a person deletes it at once. Until the fourth step the release behaves as without a hook and asks the operator to deploy exactly the verified head.
- The hook URL is a bearer credential. Anyone who can read the Vercel project (the dashboard, API tokens, connected agents) can read it and, with automatic assignment, put the current head of `main` live without any of the release's checks; marking the variable sensitive does not protect the hook itself. Deleting a hook revokes every copy of its URL at once (a person confirms). To replace the release phase's hook: create a new hook of `main`, replace the variable with only its URL, make one production deployment as in step 4, then delete the old hook. A changed or removed variable reaches the release phase only with the next production deployment.
- A hook the provider refuses (HTTP 4xx other than 408 and 429: deleted, regenerated or wrong) is stated by the release at once as `production_request_failed`: deploy exactly the default-branch head, which completes that release, and replace the hook as above for later releases. Until a request is accepted, no statement of the release says that it requests the build by itself; it asks a person to deploy. A request that is not accepted without the hook being refused (no answer, a timeout, 408, 429 or 5xx) is stated only once no request was accepted for six hours, once per outage. An outage is a run of such requests none further apart than the longest retry interval and the slowest production poll; it is measured until now, but never past that gap after its last request, so a stated outage is never taken back. After a longer gap, the next such request starts a new outage only if the outage had not lasted six hours by the end of that gap; otherwise it continues that outage, which ends only when a request is accepted or the hook is refused, and which, once the default branch moved on, is stated in place of a statement about an earlier head.
- A rollback at Vercel pauses automatic assignment until a deployment is promoted again. During that pause each request of the release phase is another staged production build (every 15 minutes, doubling to 2 hours), and the release states `production_pending`. On November 20, 2026, with assignment off, a Git-triggered production deployment still took the alias; the `vercel.json` fence above is what prevents Git-triggered production deployments.
- The release phase's proof that production runs a commit is the running production server reporting it (`VERCEL_GIT_COMMIT_SHA`) at the default-branch head. The operator also reads the alias back from Vercel.
