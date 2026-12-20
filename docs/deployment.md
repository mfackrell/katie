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
Production deployments are created in exactly two ways: by the release operator, or by the Developer Orchestrator's release phase for a project release.

Enforcement rules:
- Direct Git-based production auto-deploys are disabled through `vercel.json` (`git.deploymentEnabled.main: false`); a push to `main` never deploys. Unrelated feature-branch Preview deployments continue.
- `.github/workflows/migrate.yml` **only runs production database migrations**; it does not deploy or promote application code. Its earlier description as an enforced deployment trigger was inaccurate.
- The release operator builds an exact reviewed Git SHA for production after `ci`, `migrate-and-deploy` and `website-reviews` succeeded on it, and must not bypass required migrations or owner authority. The original Developer Orchestrator's guarded `CLOSE → PROMOTE → VERIFY → OPEN` protocol applies while its security gate is active (`docs/qualification/mission79-production-release-fence.md`).
- The release phase (`docs/developer-orchestrator/general-delivery.md`, section 8) requests the production build of `main` through the deploy hook held by the production runtime (`PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`, a sensitive production variable). It does so only after its own merge commit was qualified in full and migrated, only for a head that is that commit or a descendant whose own checks succeeded on exactly that commit (`ci` with its `gate` job, `migrate-and-deploy`, and `website-reviews` where a push run exists), and not while another release verifies production live.
- A deploy hook builds the head of its branch when the build starts and cannot pin a commit: a push in the seconds between the release's last check and the start of the build is built unchecked. The release does not accept such a build as its release until that commit's own checks succeeded. Only an exact-SHA deployment through the Vercel API pins a commit.
- The hook URL is a bearer credential: it is shown in the Vercel project settings and held by the production runtime, and any request to it builds `main`. A changed or removed variable reaches the release phase only with the next production deployment; to stop its requests at once, delete or regenerate the hook in Vercel.
- Since December 20, 2026 the Vercel project assigns `katie-mu.vercel.app` to every production deployment once it is ready (`autoAssignCustomDomains=true`): a requested build, a dashboard redeploy and `vercel --prod` go live without a promotion step. Before that the setting was off and every production deployment was promoted by hand. A rollback at Vercel pauses this assignment until a deployment is promoted again; meanwhile a requested build stays staged and the release states `production_build_pending`. On November 20, 2026 the off setting alone did not prevent a Git-triggered production deployment from taking the alias; the `vercel.json` fence above is what prevents Git-triggered production deployments.
- The release phase's proof that production runs a commit is the running production server reporting it (`VERCEL_GIT_COMMIT_SHA`) at the default-branch head. The operator also reads the alias back from Vercel.
