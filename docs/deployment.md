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

The production runner (`npm run db:migrate`, `scripts/run-migrations.mjs`, run by `.github/workflows/migrate.yml`) first audits the ledger (`scripts/audit-migration-authority.mjs`) and refuses every unapplied file that sorts at or before the newest applied one: such a file is never applied, and every later run fails until it is renamed. A new migration must therefore sort after every migration of the default branch when it merges, also when two changes that each add one merge one after the other. `ci` checks this for every pull request, merge group and dispatched commit (`node scripts/check-migration-order.mjs origin/main HEAD`): it asks the same audit what it would refuse once the change has merged, with the migrations of the default branch as fetched at the start of the run as the applied ones, and for a merge group also with those of its parent commit, which holds the groups queued before it. A pull request's run can predate the merge of another migration, so check again against a freshly fetched default branch right before merging, and rename the new file if the check fails.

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
- Configuration order, a precondition of the release phase's requests. A deploy hook that existed before may have been copied wherever its URL was ever shown, and with automatic assignment any request to it puts the current head of `main` live, so:
  1. Delete every existing deploy hook of the Vercel project, whatever its name or branch.
  2. Create a new deploy hook of `main` and store only its URL as the sensitive production variable `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`. Never store a hook that existed before the first step.
  3. Turn on automatic domain assignment (`autoAssignCustomDomains=true`) on the Vercel project and read it back.
  4. Make one production deployment, an exact-SHA deployment of the head of `main`, which carries the variable to the runtime. The runtime has the variable only from this deployment on, so the release requests no build before automatic assignment is on.

  Never turn automatic assignment on while a deploy hook created before the first step still exists; if it is found on while one exists, delete that hook at once. Until the fourth step the release behaves as without a hook and asks the operator to deploy exactly the verified head.
- The hook URL is a bearer credential. Anyone who can read the Vercel project (the dashboard, API tokens, connected agents) can read it and, with automatic assignment, put the current head of `main` live without any of the release's checks; marking the variable sensitive does not protect the hook itself. Deleting the hook in Vercel revokes every copy at once. To replace it, delete every deploy hook of the project, then repeat the second and fourth steps: create a new hook of `main`, store only its URL, and deploy once. A changed or removed variable reaches the release phase only with the next production deployment.
- A rollback at Vercel pauses automatic assignment until a deployment is promoted again. During that pause each request of the release phase is another staged production build (every 15 minutes, doubling to 2 hours), and the release states `production_pending`. On November 20, 2026, with assignment off, a Git-triggered production deployment still took the alias; the `vercel.json` fence above is what prevents Git-triggered production deployments.
- The release phase's proof that production runs a commit is the running production server reporting it (`VERCEL_GIT_COMMIT_SHA`) at the default-branch head. The operator also reads the alias back from Vercel.
